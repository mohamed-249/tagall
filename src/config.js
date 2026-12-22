'use strict';

function readConfig(env = process.env) {
  const cooldown = Number.parseInt(env.TAGALL_COOLDOWN_SECONDS || '900', 10);
  const maxMentions = Number.parseInt(env.MAX_MENTIONS_PER_MESSAGE || '40', 10);
  return {
    port: Number.parseInt(env.PORT || '3000', 10),
    databaseUrl: env.DATABASE_URL,
    pgSsl: env.PGSSL === 'true',
    pairingPhoneNumber: (env.PAIRING_PHONE_NUMBER || '').replace(/\D/g, ''),
    sessionDir: env.SESSION_DIR || './sessions/whatsapp',
    ownerWaId: env.OWNER_WA_ID || '',
    cooldownSeconds: Number.isFinite(cooldown) ? Math.max(60, cooldown) : 900,
    maxMentions: Number.isFinite(maxMentions) ? Math.min(100, Math.max(1, maxMentions)) : 40
  };
}

module.exports = { readConfig };
