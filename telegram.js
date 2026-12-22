'use strict';
const TelegramBot = require('node-telegram-bot-api');

function createTelegram({ token, whatsapp, db, logger = console }) {
  const bot = new TelegramBot(token, { polling: true });
  const awaitingPhone = new Set();

  const help = [
    'مرحباً بك في TagAllBot.',
    '',
    '/connect — ربط رقم واتساب',
    '/status — حالة الاتصال',
    '/disconnect — إنهاء الجلسة وإتاحة الحساب لمستخدم آخر',
    '/help — المساعدة',
    '',
    'يعمل حساب واتساب واحد فقط في اللحظة نفسها.',
    'بعد الربط، أوامر إدارة المجموعات تُرسل من واتساب نفسه.'
  ].join('\n');

  bot.onText(/^\/start(?:@\w+)?$/, msg => bot.sendMessage(msg.chat.id, help));
  bot.onText(/^\/help(?:@\w+)?$/, msg => bot.sendMessage(msg.chat.id, help));

  bot.onText(/^\/connect(?:@\w+)?$/, async msg => {
    if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, 'استخدم البوت في محادثة خاصة.');
    awaitingPhone.add(String(msg.from.id));
    return bot.sendMessage(msg.chat.id, 'أرسل رقم واتساب بصيغة دولية، أرقام فقط بدون +. مثال: 201001234567');
  });

  bot.onText(/^\/status(?:@\w+)?$/, msg => {
    const s = whatsapp.status(msg.from.id);
    if (s.busy) return bot.sendMessage(msg.chat.id, 'هناك مستخدم آخر يستخدم جلسة واتساب الآن.');
    if (!s.active) return bot.sendMessage(msg.chat.id, 'لا توجد جلسة نشطة لك. استخدم /connect للبدء.');
    return bot.sendMessage(msg.chat.id,
      s.ready ? (s.saved ? 'واتساب متصل والجلسة محفوظة.' : 'واتساب متصل، جارٍ حفظ الجلسة لأول مرة.') : 'جارٍ إنشاء الاتصال أو انتظار إدخال رمز الربط.');
  });

  bot.onText(/^\/disconnect(?:@\w+)?$/, async msg => {
    try {
      const stopped = await whatsapp.disconnect(msg.from.id);
      return bot.sendMessage(msg.chat.id, stopped ? 'تم إنهاء جلستك وإتاحة الخدمة لمستخدم آخر.' : 'لا توجد جلسة نشطة لك.');
    } catch (e) {
      return bot.sendMessage(msg.chat.id, e.message);
    }
  });

  bot.on('message', async msg => {
    if (!msg.text || msg.text.startsWith('/')) return;
    const id = String(msg.from.id);
    if (!awaitingPhone.has(id)) return;
    const phone = msg.text.replace(/\D/g, '');
    if (phone.length < 8 || phone.length > 15) {
      return bot.sendMessage(msg.chat.id, 'الرقم غير صحيح. أرسله بصيغة دولية من 8 إلى 15 رقمًا.');
    }
    awaitingPhone.delete(id);
    try {
      const result = await whatsapp.connect(id, phone);
      if (result.already) return bot.sendMessage(msg.chat.id, 'جلسة واتساب الخاصة بك نشطة بالفعل.');
      return bot.sendMessage(msg.chat.id, 'بدأت عملية الربط. انتظر رسالة رمز الربط هنا.');
    } catch (e) {
      return bot.sendMessage(msg.chat.id, `تعذر بدء الربط: ${e.message}`);
    }
  });

  bot.on('polling_error', e => logger.error('Telegram polling:', e.message));
  return bot;
}
module.exports = { createTelegram };
