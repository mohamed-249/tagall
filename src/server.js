'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const qrcode = require('qrcode-terminal');
const { Client, LocalAuth } = require('whatsapp-web.js');
const { readConfig } = require('./config');
const { createDatabase } = require('./services/database');
const { createAdminService } = require('./services/admins');
const { createCommandRouter } = require('./commands/router');

const config = readConfig();
let state = 'starting';
let fatalReason = null;
const app = express();
app.get('/health', (_req, res) => res.status(state === 'ready' ? 200 : 503).json({ service: 'tagallbot', state, reason: fatalReason }));
const server = app.listen(config.port, () => console.log(`Health endpoint listening on ${config.port}`));

function stopWithError(message) {
  fatalReason = message;
  state = 'fatal';
  console.error(`FATAL: ${message}`);
  server.close(() => process.exit(1));
  setTimeout(() => process.exit(1), 10000).unref();
}

async function main() {
  if (!config.ownerWaId || !config.ownerWaId.endsWith('@c.us')) throw new Error('OWNER_WA_ID is required (example: 201001234567@c.us).');
  fs.mkdirSync(config.sessionDir, { recursive: true });
  const db = createDatabase(config);
  await db.init();
  await db.addAdmin(config.ownerWaId);
  const admins = createAdminService(db);
  const client = new Client({
    authStrategy: new LocalAuth({ clientId: 'tagallbot', dataPath: path.resolve(config.sessionDir) }),
    puppeteer: { headless: true, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] },
    takeoverOnConflict: false
  });
  const router = createCommandRouter({ db, admins, config, client });

  client.on('qr', qr => {
    state = 'pairing';
    if (config.pairingPhoneNumber) {
      client.requestPairingCode(config.pairingPhoneNumber).then(code => console.log(`WhatsApp 8-digit pairing code: ${code}`)).catch(err => {
        console.error('Pairing-code request failed; scan the QR shown below instead:', err.message);
        qrcode.generate(qr, { small: true });
      });
    } else {
      console.log('Scan this QR using WhatsApp > Linked devices:');
      qrcode.generate(qr, { small: true });
    }
  });
  client.on('authenticated', () => { state = 'authenticated'; console.log('WhatsApp authentication accepted.'); });
  client.on('ready', () => { state = 'ready'; fatalReason = null; console.log('WhatsApp client ready.'); });
  client.on('auth_failure', message => stopWithError(`WhatsApp session authentication failed: ${message}. Remove the invalid session only after confirming account access, then pair again.`));
  client.on('disconnected', reason => stopWithError(`WhatsApp disconnected (${reason}). Session may be revoked or account unavailable; check the account and pair again if appropriate.`));
  client.on('message', message => router.handle(message).catch(err => console.error('Command error:', err.message)));
  client.on('message_create', message => {
    // Account-owner console only: outbound self-chat messages, never arbitrary private chats.
    if (message.fromMe && message.to === config.ownerWaId && message.from === config.ownerWaId) {
      router.handle(message).catch(err => console.error('Owner console error:', err.message));
    }
  });

  client.initialize().catch(err => stopWithError(`WhatsApp initialization failed: ${err.message}`));

  const shutdown = async () => { state = 'stopping'; try { await client.destroy(); } catch {} try { await db.close(); } catch {} server.close(() => process.exit(0)); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch(err => stopWithError(err.message));
