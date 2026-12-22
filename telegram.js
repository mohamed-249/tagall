'use strict';
const TelegramBot = require('node-telegram-bot-api');

function createTelegram({ token, whatsapp, db, logger = console }) {
  const bot = new TelegramBot(token, { polling: true });
  const awaitingPhone = new Set();
  const menu = {
    inline_keyboard: [
      [{ text: '🔗 ربط واتساب', callback_data: 'connect' }, { text: '📊 حالة الاتصال', callback_data: 'status' }],
      [{ text: '⛔ إنهاء الجلسة', callback_data: 'disconnect' }, { text: '❓ المساعدة', callback_data: 'help' }]
    ]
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

  function sendMenu(chatId, text) {
    return bot.sendMessage(chatId, text, menuOptions);
  }

  function requestPhone(msg) {
    if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, 'استخدم البوت في محادثة خاصة.');
    awaitingPhone.add(String(msg.from.id));
    return bot.sendMessage(msg.chat.id, 'أرسل رقم واتساب بصيغة دولية، أرقام فقط بدون +. مثال: 201001234567', {
      reply_markup: { inline_keyboard: [[{ text: 'إلغاء', callback_data: 'cancel' }]] }
    });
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

  bot.onText(/^\/start(?:@\w+)?$/, msg => sendMenu(msg.chat.id, help));
  bot.onText(/^\/help(?:@\w+)?$/, msg => sendMenu(msg.chat.id, help));
  bot.onText(/^\/connect(?:@\w+)?$/, requestPhone);
  bot.onText(/^\/status(?:@\w+)?$/, sendStatus);
  bot.onText(/^\/disconnect(?:@\w+)?$/, disconnect);

  bot.on('callback_query', async query => {
    if (!query.message) return bot.answerCallbackQuery(query.id);
    const msg = { chat: query.message.chat, from: query.from };
    try {
      switch (query.data) {
        case 'connect':
          await bot.answerCallbackQuery(query.id);
          return requestPhone(msg);
        case 'status':
          await bot.answerCallbackQuery(query.id);
          return sendStatus(msg);
        case 'disconnect':
          await bot.answerCallbackQuery(query.id);
          return disconnect(msg);
        case 'help':
          await bot.answerCallbackQuery(query.id);
          return sendMenu(msg.chat.id, help);
        case 'cancel':
          awaitingPhone.delete(String(query.from.id));
          await bot.answerCallbackQuery(query.id, { text: 'تم الإلغاء.' });
          return sendMenu(msg.chat.id, 'تم إلغاء ربط واتساب.');
        default:
          return bot.answerCallbackQuery(query.id);
      }
    } catch (e) {
      logger.error('Telegram button:', e.message);
      return bot.answerCallbackQuery(query.id, { text: 'تعذر تنفيذ الطلب.' });
    }
  });

  bot.on('message', async msg => {
    if (!msg.text || msg.text.startsWith('/')) return;
    const actions = {
      '🔗 ربط واتساب': requestPhone,
      '📊 حالة الاتصال': sendStatus,
      '⛔ إنهاء الجلسة': disconnect,
      '❓ المساعدة': message => sendMenu(message.chat.id, help)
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

  bot.on('polling_error', e => logger.error('Telegram polling:', e.message));
  return bot;
}
module.exports = { createTelegram };
