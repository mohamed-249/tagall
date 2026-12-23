'use strict';
const dns = require('node:dns').promises;
const https = require('node:https');
const TelegramBot = require('node-telegram-bot-api');
const { COUNTRIES, COUNTRY_CODES, makeInternationalNumber } = require('./countries');
const { downloadVideo } = require('./video-downloader');

const COUNTRY_PAGE_SIZE = 20;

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
  const awaitingCountry = new Set();
  const awaitingNumber = new Map();
  const awaitingVideoUrl = new Set();
  const menu = {
    keyboard: [
      ['🔗 ربط واتساب', '📊 حالة الاتصال'],
      ['🎬 تنزيل فيديو'],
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
    'بعد الربط، أوامر إدارة المجموعات تُرسل من واتساب نفسه.',
    'يمكن تنزيل روابط HTTPS المباشرة والمصرح بها لملفات الفيديو بحجم أقصى 20 MB.'
  ].join('\n');
  let lastPrivateChatId = null;
  let lastPollingNoticeAt = 0;
  let lastPollingError = null;

  function sendMenu(chatId, text) {
    return bot.sendMessage(chatId, text, menuOptions);
  }

  function requestPhone(msg) {
    if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, 'استخدم البوت في محادثة خاصة.');
    const userId = String(msg.from.id);
    awaitingCountry.add(userId);
    awaitingNumber.delete(userId);
    awaitingVideoUrl.delete(userId);
    return bot.sendMessage(msg.chat.id, 'اختر الدولة من الأزرار أو أرسل اختصارها المكوّن من حرفين (مثال: SD).', {
      reply_markup: countryKeyboard(0)
    });
  }

  function requestVideoUrl(msg) {
    if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, 'استخدم تنزيل الفيديو في محادثة خاصة.');
    const userId = String(msg.from.id);
    awaitingCountry.delete(userId);
    awaitingNumber.delete(userId);
    awaitingVideoUrl.add(userId);
    return bot.sendMessage(msg.chat.id,
      'أرسل رابط HTTPS مباشر لفيديو تملك حق تنزيله (MP4/WebM وغيرها، حتى 20 MB). لا تدعم روابط صفحات المنصات أو الفيديوهات المحمية.');
  }

  async function handleVideoUrl(msg, userId) {
    awaitingVideoUrl.delete(userId);
    await bot.sendMessage(msg.chat.id, 'جارٍ التحقق من الرابط وتنزيل الفيديو...');
    let video;
    try {
      video = await downloadVideo(msg.text);
      await bot.sendDocument(msg.chat.id, video.filePath, {
        caption: 'تم تنزيل الفيديو من الرابط المباشر.'
      }, {
        filename: video.fileName,
        contentType: video.contentType
      });
    } catch (error) {
      awaitingVideoUrl.add(userId);
      return bot.sendMessage(msg.chat.id, `تعذر تنزيل الفيديو: ${error.message}\nأرسل رابطًا آخر أو اختر إلغاء.`);
    } finally {
      if (video) await video.cleanup().catch(error => logger.error('Video cleanup:', error.message));
    }
  }

  function countryKeyboard(page) {
    const pageCount = Math.ceil(COUNTRY_CODES.length / COUNTRY_PAGE_SIZE);
    const currentPage = Math.max(0, Math.min(page, pageCount - 1));
    const entries = COUNTRY_CODES.slice(currentPage * COUNTRY_PAGE_SIZE, (currentPage + 1) * COUNTRY_PAGE_SIZE);
    const rows = [];
    for (let index = 0; index < entries.length; index += 4) {
      rows.push(entries.slice(index, index + 4).map(code => ({
        text: `${code} (+${COUNTRIES.get(code).callingCode})`,
        callback_data: `country:${code}`
      })));
    }
    const navigation = [];
    if (currentPage > 0) navigation.push({ text: '◀️ السابق', callback_data: `country_page:${currentPage - 1}` });
    navigation.push({ text: `${currentPage + 1}/${pageCount}`, callback_data: 'country_page:current' });
    if (currentPage < pageCount - 1) navigation.push({ text: 'التالي ▶️', callback_data: `country_page:${currentPage + 1}` });
    rows.push(navigation);
    return { inline_keyboard: rows };
  }

  function chooseCountry(msg, countryCode) {
    const userId = String(msg.from.id);
    const code = String(countryCode || '').trim().toUpperCase();
    const country = COUNTRIES.get(code);
    if (!country) return bot.sendMessage(msg.chat.id, 'اختصار الدولة غير معروف. اختر دولة من الأزرار أو أرسل اختصارًا مثل SD.');
    awaitingCountry.delete(userId);
    awaitingNumber.set(userId, code);
    return bot.sendMessage(msg.chat.id,
      `تم اختيار ${code} (+${country.callingCode}). أرسل رقمك المحلي بدون رمز الدولة؛ سنضيفه تلقائيًا.`);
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
    const userId = String(msg.from.id);
    awaitingCountry.delete(userId);
    awaitingNumber.delete(userId);
    awaitingVideoUrl.delete(userId);
    return sendMenu(msg.chat.id, 'تم إلغاء العملية.');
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
  bot.onText(/^\/download(?:@\w+)?$/, requestVideoUrl);

  bot.on('callback_query', async query => {
    const countryPageMatch = /^country_page:(\d+)$/.exec(query.data || '');
    const countryMatch = /^country:([A-Z]{2})$/.exec(query.data || '');
    if (!countryPageMatch && !countryMatch) return bot.answerCallbackQuery(query.id);
    const msg = query.message;
    if (!msg || msg.chat.type !== 'private' || !awaitingCountry.has(String(query.from.id))) {
      return bot.answerCallbackQuery(query.id, { text: 'انتهت صلاحية اختيار الدولة؛ ابدأ الربط من جديد.' });
    }
    if (countryPageMatch) {
      const page = Number(countryPageMatch[1]);
      await bot.answerCallbackQuery(query.id);
      return bot.editMessageReplyMarkup(countryKeyboard(page), { chat_id: msg.chat.id, message_id: msg.message_id });
    }
    await bot.answerCallbackQuery(query.id);
    return chooseCountry({ chat: msg.chat, from: query.from }, countryMatch[1]);
  });

  bot.on('message', async msg => {
    if (msg.chat.type === 'private') lastPrivateChatId = msg.chat.id;
    if (!msg.text || msg.text.startsWith('/')) return;
    const actions = {
      '🔗 ربط واتساب': requestPhone,
      '📊 حالة الاتصال': sendStatus,
      '🎬 تنزيل فيديو': requestVideoUrl,
      '⛔ إنهاء الجلسة': disconnect,
      '❓ المساعدة': message => sendMenu(message.chat.id, help),
      '🩺 تشخيص': sendDiagnostics,
      '↩️ إلغاء': cancelConnection
    };
    if (actions[msg.text]) return actions[msg.text](msg);
    const id = String(msg.from.id);
    if (awaitingVideoUrl.has(id)) return handleVideoUrl(msg, id);
    if (awaitingCountry.has(id)) return chooseCountry(msg, msg.text);
    const countryCode = awaitingNumber.get(id);
    if (!countryCode) return;
    const phone = makeInternationalNumber(countryCode, msg.text);
    if (!phone) {
      return bot.sendMessage(msg.chat.id, 'الرقم غير صحيح. أرسله كرقم محلي بدون رمز الدولة، من دون أحرف.');
    }
    awaitingNumber.delete(id);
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
