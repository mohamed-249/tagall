'use strict';

const HELP = [
  'أوامر TagAllBot:',
  '.help — عرض المساعدة',
  '.tagall — منشن أعضاء المجموعة الحالية (للأدمنز فقط)',
  '.ping — فحص الاستجابة',
  '.groupid — عرض معرّف المجموعة',
  '',
  'إدارة الحساب من دردشة الحساب مع نفسه فقط:',
  '.addadmin 201XXXXXXXXX',
  '.removeadmin 201XXXXXXXXX',
  '.listadmins',
  '.allowgroup GROUP_ID',
  '.denygroup GROUP_ID'
].join('\n');

function normalizeWaId(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `${digits}@c.us`;
}

function createCommandRouter({ db, config, client, telegramId, logger = console }) {
  async function reply(message, text) { await message.reply(text); }

  async function handle(message) {
    const body = (message.body || '').trim();
    if (!body.startsWith('.')) return;
    const [rawCommand, ...args] = body.split(/\s+/);
    const command = rawCommand.toLowerCase();
    const sender = message.author || message.from;
    const isGroup = Boolean(message.from && message.from.endsWith('@g.us'));
    const selfId = client.info?.wid?._serialized;
    const isSelfChat = !isGroup && message.from === selfId;
    const ownerId = selfId;

    if (command === '.ping') return reply(message, 'pong');
    if (command === '.help') return reply(message, HELP);
    if (command === '.groupid') return isGroup ? reply(message, `Group ID: ${message.from}`) : reply(message, 'هذا الأمر متاح داخل المجموعات فقط.');

    if (['.addadmin', '.removeadmin', '.listadmins', '.allowgroup', '.denygroup'].includes(command)) {
      if (!isSelfChat || !message.fromMe || sender !== ownerId) {
        return reply(message, 'هذه الأوامر متاحة من دردشة الحساب مع نفسه فقط.');
      }
      if (command === '.listadmins') {
        const list = await db.listAdmins(telegramId);
        return reply(message, list.length ? `الأدمنز:\n${list.join('\n')}` : 'لا يوجد أدمنز مسجلون.');
      }
      if (command === '.addadmin' || command === '.removeadmin') {
        const id = normalizeWaId(args[0]);
        if (!id) return reply(message, 'اكتب الرقم بصيغة دولية، أرقام فقط، من 8 إلى 15 رقمًا.');
        if (id === ownerId) return reply(message, 'مالك الحساب لديه صلاحيات الإدارة بالفعل.');
        if (command === '.addadmin') {
          await db.addAdmin(telegramId, id);
          return reply(message, `تمت إضافة الأدمن: ${id}`);
        }
        await db.removeAdmin(telegramId, id);
        return reply(message, `تمت إزالة الأدمن: ${id}`);
      }
      const groupId = args[0];
      if (!groupId || !groupId.endsWith('@g.us')) return reply(message, 'أرسل معرّف المجموعة كاملًا وينتهي بـ @g.us. استخدم .groupid داخل المجموعة أولًا.');
      if (command === '.allowgroup') {
        await db.allowGroup(telegramId, groupId, ownerId);
        return reply(message, `تم تفعيل المجموعة: ${groupId}`);
      }
      await db.denyGroup(telegramId, groupId);
      return reply(message, `تم إيقاف المجموعة: ${groupId}`);
    }

    if (command !== '.tagall') return;
    if (!isGroup) return reply(message, 'الأمر .tagall يعمل داخل المجموعات فقط.');
    if (!(await db.isAdmin(telegramId, sender))) return reply(message, 'غير مصرح: هذا الأمر للأدمنز المسجلين فقط.');
    if (!(await db.isGroupAllowed(telegramId, message.from))) return reply(message, 'هذه المجموعة غير مفعّلة. فعّلها من دردشة الحساب مع نفسه.');

    const cooldown = await db.takeCooldown(telegramId, message.from, config.cooldownSeconds);
    if (!cooldown.allowed) return reply(message, `انتظر ${cooldown.remaining} ثانية قبل استخدام الأمر مجددًا.`);

    const chat = await message.getChat();
    if (!chat.isGroup || !Array.isArray(chat.participants)) return reply(message, 'تعذر التحقق من أعضاء المجموعة؛ لم يتم إرسال أي منشن.');
    const ids = chat.participants.map(p => p.id?._serialized).filter(id => id && id !== selfId);
    if (ids.length > config.maxMentions) return reply(message, `عدد الأعضاء (${ids.length}) يتجاوز الحد (${config.maxMentions}). لم يتم إرسال منشن.`);
    if (!ids.length) return reply(message, 'لا يوجد أعضاء قابلون للمنشن.');

    const contacts = await Promise.all(ids.map(id => client.getContactById(id)));
    await chat.sendMessage(`تنبيه جماعي من أحد أدمنز المجموعة. (${ids.length} عضو)`, { mentions: contacts });
    logger.info?.(`tagall sent for Telegram user ${telegramId} in ${message.from}; mentions=${ids.length}`);
  }

  return { handle, helpText: HELP };
}
module.exports = { createCommandRouter, normalizeWaId, HELP };
