'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer');
const { Client, RemoteAuth } = require('whatsapp-web.js');
const { createCommandRouter } = require('./router');

function makeBrowserUserAgent(versionOutput) {
  const match = String(versionOutput).match(/(?:Chrome|Chromium)\s+([\d.]+)/i);
  if (!match) throw new Error(`Unable to detect Chromium version from: ${versionOutput}`);
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${match[1]} Safari/537.36`;
}

function getBrowserUserAgent() {
  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || puppeteer.executablePath();
  let versionOutput;
  try {
    versionOutput = execFileSync(executablePath, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (e) {
    throw new Error(`Unable to read Chromium version from ${executablePath}: ${e.message}`);
  }
  return makeBrowserUserAgent(versionOutput);
}

function safePageAddress(page) {
  try {
    const url = new URL(page.url());
    return `${url.origin}${url.pathname}`;
  } catch {
    return 'unavailable';
  }
}

function makeCipher(keyHex) {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error('SESSION_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 bytes).');
  }
  const key = Buffer.from(keyHex, 'hex');
  return {
    encrypt(buffer) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(buffer), cipher.final()]);
      return { data, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
    },
    decrypt(row) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(row.session_iv, 'hex'));
      decipher.setAuthTag(Buffer.from(row.session_tag, 'hex'));
      return Buffer.concat([decipher.update(row.session_zip), decipher.final()]);
    }
  };
}

function createWhatsAppManager({ db, config, telegram, logger = console }) {
  const cipher = makeCipher(config.encryptionKey);
  let active = null;
  let starting = false;
  let lastInitializationError = null;

  function createStore(telegramId) {
    const sessionName = `RemoteAuth-tg_${String(telegramId).replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const zipPath = path.resolve('.wwebjs_auth', `${sessionName}.zip`);
    return {
      async sessionExists({ session }) {
        if (session !== sessionName) return false;
        return db.hasSession(telegramId);
      },
      async save({ session }) {
        if (session !== sessionName) throw new Error('Session key mismatch.');
        const zip = await fs.promises.readFile(zipPath);
        await db.saveSession(telegramId, cipher.encrypt(zip));
      },
      async extract({ session, path: targetPath }) {
        if (session !== sessionName) throw new Error('Session key mismatch.');
        const row = await db.getSession(telegramId);
        if (!row?.session_zip) throw new Error('No saved WhatsApp session found.');
        await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
        await fs.promises.writeFile(targetPath, cipher.decrypt(row));
      },
      async delete({ session }) {
        if (session !== sessionName) return;
        await db.saveSession(telegramId, { data: null, iv: null, tag: null });
      }
    };
  }

  async function stopActive(tgId) {
    if (!active) return;
    if (String(active.telegramId) !== String(tgId)) {
      throw new Error('هناك مستخدم آخر يستخدم جلسة واتساب حالياً. انتظر حتى ينهي جلسته.');
    }
    const current = active;
    clearTimeout(current.startupTimer);
    active = null;
    try {
      if (current.client.authStrategy?.storeRemoteSession) {
        await current.client.authStrategy.storeRemoteSession().catch(() => {});
      }
      await current.client.destroy();
    } catch (e) { logger.warn('WhatsApp shutdown:', e.message); }
  }

  async function connect(tgId, phone) {
    if (starting) throw new Error('هناك عملية ربط جارية. انتظر قليلاً.');
    if (active) {
      if (String(active.telegramId) === String(tgId)) return { already: true };
      throw new Error('حساب واتساب آخر نشط الآن. اطلب من صاحبه تنفيذ /disconnect أولاً.');
    }
    starting = true;
    try {
      lastInitializationError = null;
      await db.savePhone(tgId, phone);
      const clientId = `tg_${String(tgId).replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const userAgent = getBrowserUserAgent();
      const client = new Client({
        authStrategy: new RemoteAuth({
          clientId,
          dataPath: path.resolve('.wwebjs_auth'),
          store: createStore(tgId),
          backupSyncIntervalMs: 60000
        }),
        pairWithPhoneNumber: {
          phoneNumber: phone,
          showNotification: true,
          intervalMs: 180000
        },
        authTimeoutMs: 120000,
        userAgent,
        puppeteer: {
          headless: true,
          executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        },
        takeoverOnConflict: false
      });
      active = { telegramId: String(tgId), client, ready: false, saved: false, startupTimer: null };
      const router = createCommandRouter({ db, config, client, telegramId: tgId, logger });
      const startupErrors = [];
      function recordStartupError(error) {
        startupErrors.push(String(error).slice(0, 400));
        if (startupErrors.length > 10) startupErrors.shift();
      }

      client.on('code', code => {
        if (active?.client === client) {
          clearTimeout(active.startupTimer);
          active.startupTimer = null;
        }
        telegram.sendMessage(tgId,
          `رمز ربط واتساب الخاص بك:\n\n<code>${code}</code>\n\nأدخل الرمز في واتساب من الأجهزة المرتبطة. لا تشاركه مع أي شخص.`,
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{
                text: '📋 نسخ رمز الربط',
                copy_text: { text: code }
              }]]
            }
          }).catch(e => logger.error('Telegram pairing code:', e.message));
      });
      client.on('authenticated', () => {
        if (active?.client === client) {
          clearTimeout(active.startupTimer);
          active.startupTimer = null;
        }
        telegram.sendMessage(tgId, 'تم قبول المصادقة، جارٍ تجهيز الاتصال...').catch(() => {});
      });
      client.on('ready', async () => {
        if (active?.client !== client) return;
        clearTimeout(active.startupTimer);
        active.startupTimer = null;
        active.ready = true;
        await db.addAdmin(tgId, client.info.wid._serialized);
        await telegram.sendMessage(tgId, `تم ربط واتساب بنجاح: ${client.info.wid._serialized}\nالحساب الآن هو الحساب النشط الوحيد.`);
      });
      client.on('remote_session_saved', () => {
        if (active?.client === client) active.saved = true;
        telegram.sendMessage(tgId, 'تم حفظ جلسة واتساب في قاعدة البيانات.').catch(() => {});
      });
      client.on('auth_failure', msg => {
        if (active?.client !== client) return;
        clearTimeout(active.startupTimer);
        telegram.sendMessage(tgId, `فشل توثيق واتساب: ${msg}`).catch(() => {});
        active = null;
        client.destroy().catch(() => {});
      });
      client.on('disconnected', reason => {
        if (active?.client !== client) return;
        clearTimeout(active.startupTimer);
        telegram.sendMessage(tgId, `انقطع اتصال واتساب: ${reason}`).catch(() => {});
        active = null;
      });
      client.on('message', msg => router.handle(msg).catch(e => logger.error('WhatsApp command:', e.message)));
      client.on('message_create', msg => {
        const self = client.info?.wid?._serialized;
        if (msg.fromMe && msg.to === self && msg.from === self) {
          router.handle(msg).catch(e => logger.error('WhatsApp owner command:', e.message));
        }
      });
      let diagnosticsTimer;
      const initialization = client.initialize();
      diagnosticsTimer = setInterval(() => {
        const page = client.pupPage;
        if (!page || page.isClosed()) return;
        clearInterval(diagnosticsTimer);
        page.on('pageerror', error => {
          recordStartupError(`page error: ${error.message}`);
          logger.error('WhatsApp page error:', error.message);
        });
        page.on('console', message => {
          if (message.type() === 'error') {
            const text = message.text().slice(0, 400);
            recordStartupError(`browser console: ${text}`);
            logger.warn('WhatsApp browser console:', text);
          }
        });
        page.on('requestfailed', request => {
          const failure = request.failure()?.errorText || 'unknown';
          const detail = `request failed: ${safePageAddress({ url: () => request.url() })} (${failure})`;
          recordStartupError(detail);
          logger.warn('WhatsApp', detail);
        });
        page.on('response', response => {
          if (response.status() < 400) return;
          const detail = `HTTP ${response.status()}: ${safePageAddress({ url: () => response.url() })}`;
          recordStartupError(detail);
          logger.warn('WhatsApp', detail);
        });
      }, 100);
      active.startupTimer = setTimeout(async () => {
        if (active?.client !== client) return;
        active = null;
        const message = 'لم يكتمل تحميل WhatsApp Web أو لم يصل رمز الربط خلال 180 ثانية. راجع سجلات الاستضافة ثم أعد المحاولة.';
        logger.error('WhatsApp pairing timed out for Telegram user', tgId);
        await client.destroy().catch(e => logger.warn('WhatsApp timeout shutdown:', e.message));
        await telegram.sendMessage(tgId, message).catch(e => logger.warn('Telegram timeout notice:', e.message));
      }, 180000);
      initialization.catch(async e => {
        clearInterval(diagnosticsTimer);
        if (active?.client !== client) return;
        clearTimeout(active.startupTimer);
        active = null;
        const page = client.pupPage;
        let pageTitle = 'unavailable';
        try {
          if (page && !page.isClosed()) pageTitle = await page.title();
        } catch (titleError) {
          logger.warn('WhatsApp page title:', titleError.message);
        }
        const pageAddress = page && !page.isClosed() ? safePageAddress(page) : 'unavailable';
        const detail = `تعذر تحميل WhatsApp Web قبل إصدار رمز الربط: ${e.message}\nالصفحة: ${pageTitle} (${pageAddress}).`;
        lastInitializationError = [detail, ...startupErrors.slice(-5)].join('\n');
        logger.error('WhatsApp initialization:', e.message, `page=${pageAddress}`, `title=${pageTitle}`, startupErrors.slice(-5).join(' | '));
        await client.destroy().catch(() => {});
        await telegram.sendMessage(tgId, `${lastInitializationError}\nأرسل هذا التشخيص للدعم.`).catch(sendError => {
          logger.warn('Telegram initialization notice:', sendError.message);
        });
      });
      initialization.then(() => clearInterval(diagnosticsTimer), () => {});
      return { started: true };
    } catch (e) {
      active = null;
      throw e;
    } finally {
      starting = false;
    }
  }

  async function disconnect(tgId) {
    if (!active) return false;
    await stopActive(tgId);
    return true;
  }

  async function shutdown() {
    if (!active) return;
    const current = active;
    clearTimeout(current.startupTimer);
    active = null;
    try {
      if (current.client.authStrategy?.storeRemoteSession) {
        await current.client.authStrategy.storeRemoteSession().catch(() => {});
      }
      await current.client.destroy();
    } catch (e) { logger.warn('WhatsApp shutdown:', e.message); }
  }

  function status(tgId) {
    if (!active) return { active: false };
    if (String(active.telegramId) !== String(tgId)) return { active: false, busy: true };
    return { active: true, ready: active.ready, saved: active.saved };
  }

  function diagnostics(tgId) {
    return { status: status(tgId), lastInitializationError };
  }

  return { connect, disconnect, status, diagnostics, shutdown };
}
module.exports = { createWhatsAppManager, makeBrowserUserAgent };
