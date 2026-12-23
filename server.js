'use strict';
const dns = require('node:dns');
const express = require('express');
const { readConfig } = require('./config');
const { createDatabase } = require('./database');
const { createWhatsAppManager } = require('./whatsapp');
const { createTelegram } = require('./telegram');

dns.setDefaultResultOrder('ipv4first');

async function main() {
  const config = readConfig();
  if (!config.telegramToken) throw new Error('TELEGRAM_BOT_TOKEN is missing.');
  const db = createDatabase(config);
  await db.init();

  const app = express();
  app.get('/health', (_req, res) => res.json({ service: 'tagallbot-multi', state: 'ok' }));
  const server = app.listen(config.port, () => console.log(`Health endpoint listening on ${config.port}`));

  const telegramProxy = {
    sendMessage: (...args) => bot.sendMessage(...args)
  };
  let bot;
  const whatsapp = createWhatsAppManager({ db, config, telegram: telegramProxy });
  bot = createTelegram({ token: config.telegramToken, whatsapp, db });

  const shutdown = async () => {
    try { await whatsapp.shutdown(); } catch {}
    try { await bot.stopPolling(); } catch {}
    try { await db.close(); } catch {}
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
main().catch(err => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
