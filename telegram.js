'use strict';
const dns = require('node:dns').promises;
const https = require('node:https');
const TelegramBot = require('node-telegram-bot-api');

function summarizeError(error, depth = 0) {
  if (!error || depth > 3) return '';
  const code = error.code ? `${error.code}: ` : '';
  const message = String(error.message || error).replace(/\/bot\d+:[A-Za-z0-9_-]+/g, '/bot[REDACTED]');
  const nested = [
    ...(Array.isArray(error.errors) ? error.errors.slice(0, 5) : []),
    ...(error.cause ? [error.cause] : [])
  ].map(item => summarizeError(item, depth + 1)).filter(Boolean);
  return [code + message, ...nested].join(' <- ');
}

async function probeHttps(hostname) {
  try {
    const addresses = await dns.lookup(hostname, { all: true });
    const response = await new Promise((resolve, reject) => {
      const request = https.get({ hostname, path: '/', timeout: 6000 }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      request.on('timeout', () => request.destroy(Object.assign(new Error('connection timed out'), { code: 'ETIMEDOUT' })));
      request.on('error', reject);
    });
    return `${hostname}: reachable (HTTP ${response}; ${addresses.map(address => address.address).join(', ')})`;
  } catch (error) {
    return `${hostname}: failed (${summarizeError(error)})`;
  }
}

function createTelegram({ token, whatsapp, db, logger = console }) {
  const bot = new TelegramBot(token, { polling: true });
  const awaitingPhone = new Set();
  const menu = {
    keyboard: [
      ['🔗 ربط واتساب', '📊 حالة الاتصال'],
      ['⛔ إنهاء الجلسة', '❓ المساعدة'],
      ['🩺 تشخيص', '↩️ إلغاء']
    ],
    resize_keyboard: true,
    is_persistent: true
  };
  const menuOptions = { reply_markup: menu };

  const help = [
    'مرحباً بك في TagAllBot.',
    '',
    'استخدم الأزرار لإدارة اتصال واتساب.',
    '',
    'يعمل حساب واتساب واحد فقط في اللحظة نفسها.',
    'بعد الربط، أوامر إدارة المجموعات تُرسل من واتساب نفسه.'
  ].join('\n');
  let lastPrivateChatId = null;
  let lastPollingNoticeAt = 0;
  let lastPollingError = null;

  function sendMenu(chatId, text) {
    return bot.sendMessage(chatId, text, menuOptions);
  }

  function requestPhone(msg) {
    if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, 'استخدم البوت في محادثة خاصة.');
    awaitingPhone.add(String(msg.from.id));
    return bot.sendMessage(msg.chat.id, 'أرسل رقم واتساب بصيغة دولية، أرقام فقط بدون +. مثال: 201001234567');
  }

  function sendStatus(msg) {
    const s = whatsapp.status(msg.from.id);
    if (s.busy) return sendMenu(msg.chat.id, 'هناك مستخدم آخر يستخدم جلسة واتساب الآن.');
    if (!s.active) return sendMenu(msg.chat.id, 'لا توجد جلسة نشطة لك.');
    return sendMenu(msg.chat.id,
      s.ready ? (s.saved ? 'واتساب متصل والجلسة محفوظة.' : 'واتساب متصل، جارٍ حفظ الجلسة لأول مرة.') : 'جارٍ إنشاء الاتصال أو انتظار إدخال رمز الربط.');
  }

  async function disconnect(msg) {
    try {
      const stopped = await whatsapp.disconnect(msg.from.id);
      return sendMenu(msg.chat.id, stopped ? 'تم إنهاء جلستك وإتاحة الخدمة لمستخدم آخر.' : 'لا توجد جلسة نشطة لك.');
    } catch (e) {
      return sendMenu(msg.chat.id, e.message);
    }
  }

  function cancelConnection(msg) {
    awaitingPhone.delete(String(msg.from.id));
    return sendMenu(msg.chat.id, 'تم إلغاء ربط واتساب.');
  }

  async function sendDiagnostics(msg) {
    const [telegramNetwork, whatsappNetwork] = await Promise.all([
      probeHttps('api.telegram.org'),
      probeHttps('web.whatsapp.com')
    ]);
    const diagnostics = whatsapp.diagnostics?.(msg.from.id);
    const lines = [
      'تشخيص الاتصال:',
      `Telegram API: ${telegramNetwork}`,
      `WhatsApp Web: ${whatsappNetwork}`,
      `جلسة البوت: ${diagnostics?.status?.active ? 'نشطة' : diagnostics?.status?.busy ? 'مشغول بمستخدم آخر' : 'غير نشطة'}`
    ];
    if (lastPollingError) lines.push(`آخر خطأ Telegram polling: ${lastPollingError}`);
    if (diagnostics?.lastInitializationError) lines.push(`آخر خطأ WhatsApp:\n${diagnostics.lastInitializationError}`);
    return bot.sendMessage(msg.chat.id, lines.join('\n').slice(0, 3900), menuOptions);
  }

  bot.onText(/^\/start(?:@\w+)?$/, msg => sendMenu(msg.chat.id, help));
  bot.onText(/^\/help(?:@\w+)?$/, msg => sendMenu(msg.chat.id, help));
  bot.onText(/^\/connect(?:@\w+)?$/, requestPhone);
  bot.onText(/^\/status(?:@\w+)?$/, sendStatus);
  bot.onText(/^\/disconnect(?:@\w+)?$/, disconnect);
  bot.onText(/^\/diagnostics(?:@\w+)?$/, sendDiagnostics);

  bot.on('message', async msg => {
    if (msg.chat.type === 'private') lastPrivateChatId = msg.chat.id;
    if (!msg.text || msg.text.startsWith('/')) return;
    const actions = {
      '🔗 ربط واتساب': requestPhone,
      '📊 حالة الاتصال': sendStatus,
      '⛔ إنهاء الجلسة': disconnect,
      '❓ المساعدة': message => sendMenu(message.chat.id, help),
      '🩺 تشخيص': sendDiagnostics,
      '↩️ إلغاء': cancelConnection
    };
    if (actions[msg.text]) return actions[msg.text](msg);
    const id = String(msg.from.id);
    if (!awaitingPhone.has(id)) return;
    const phone = msg.text.replace(/\D/g, '');
    if (phone.length < 8 || phone.length > 15) {
      return bot.sendMessage(msg.chat.id, 'الرقم غير صحيح. أرسله بصيغة دولية من 8 إلى 15 رقمًا.');
    }
    awaitingPhone.delete(id);
    await bot.sendMessage(msg.chat.id, 'بدأت عملية الربط. عند جاهزية واتساب سيصل رمز الربط هنا.');
    try {
      const result = await whatsapp.connect(id, phone);
      if (result.already) return sendMenu(msg.chat.id, 'جلسة واتساب الخاصة بك نشطة بالفعل.');
    } catch (e) {
      return sendMenu(msg.chat.id, `تعذر بدء الربط: ${e.message}`);
    }
  });

  bot.on('polling_error', e => {
    lastPollingError = summarizeError(e);
    logger.error('Telegram polling:', lastPollingError);
    if (!lastPrivateChatId || Date.now() - lastPollingNoticeAt < 60000) return;
    lastPollingNoticeAt = Date.now();
    bot.sendMessage(lastPrivateChatId, `تعطل اتصال Telegram polling:\n${lastPollingError.slice(0, 2500)}`)
      .catch(sendError => logger.warn('Telegram polling diagnostic notice:', summarizeError(sendError)));
  });
  return bot;
}
module.exports = { createTelegram, summarizeError, probeHttps };
