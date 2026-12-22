'use strict';

function readConfig(env = process.env) {
  const cooldown = Number.parseInt(env.TAGALL_COOLDOWN_SECONDS || '900', 10);
  const maxMentions = Number.parseInt(env.MAX_MENTIONS_PER_MESSAGE || '40', 10);
  const key = (env.SESSION_ENCRYPTION_KEY || '').trim();
  return {
    port: Number.parseInt(env.PORT || '3000', 10),
    databaseUrl: env.DATABASE_URL || '',
    pgSsl: env.PGSSL === 'true',
    telegramToken: env.TELEGRAM_BOT_TOKEN || '',
    encryptionKey: key,
    cooldownSeconds: Number.isFinite(cooldown) ? Math.max(60, cooldown) : 900,
    maxMentions: Number.isFinite(maxMentions) ? Math.min(100, Math.max(1, maxMentions)) : 40
  };
}

module.exports = { readConfig };
