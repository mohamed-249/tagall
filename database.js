'use strict';
const { Pool } = require('pg');

function createDatabase(config) {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is missing.');
  const pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.pgSsl ? { rejectUnauthorized: false } : false
  });

  async function init() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_sessions (
        telegram_id TEXT PRIMARY KEY,
        phone TEXT NOT NULL,
        session_zip BYTEA,
        session_iv TEXT,
        session_tag TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS wa_admins (
        telegram_id TEXT NOT NULL,
        wa_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (telegram_id, wa_id)
      );
      CREATE TABLE IF NOT EXISTS wa_allowed_groups (
        telegram_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        enabled_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (telegram_id, group_id)
      );
      CREATE TABLE IF NOT EXISTS wa_cooldowns (
        telegram_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        last_used_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (telegram_id, group_id)
      );
    `);
  }

  return {
    pool, init,
    async savePhone(tgId, phone) {
      await pool.query(
        `INSERT INTO whatsapp_sessions(telegram_id, phone) VALUES($1,$2)
         ON CONFLICT(telegram_id) DO UPDATE SET phone=EXCLUDED.phone, updated_at=NOW()`,
        [String(tgId), phone]
      );
    },
    async saveSession(tgId, encrypted) {
      await pool.query(
        `UPDATE whatsapp_sessions SET session_zip=$2, session_iv=$3, session_tag=$4, updated_at=NOW()
         WHERE telegram_id=$1`,
        [String(tgId), encrypted.data, encrypted.iv, encrypted.tag]
      );
    },
    async getSession(tgId) {
      const r = await pool.query(
        'SELECT session_zip, session_iv, session_tag FROM whatsapp_sessions WHERE telegram_id=$1',
        [String(tgId)]
      );
      return r.rows[0] || null;
    },
    async hasSession(tgId) {
      const r = await pool.query(
        'SELECT 1 FROM whatsapp_sessions WHERE telegram_id=$1 AND session_zip IS NOT NULL',
        [String(tgId)]
      );
      return r.rowCount > 0;
    },
    async addAdmin(tgId, waId) {
      await pool.query('INSERT INTO wa_admins(telegram_id,wa_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [String(tgId), waId]);
    },
    async removeAdmin(tgId, waId) {
      await pool.query('DELETE FROM wa_admins WHERE telegram_id=$1 AND wa_id=$2', [String(tgId), waId]);
    },
    async isAdmin(tgId, waId) {
      const r = await pool.query('SELECT 1 FROM wa_admins WHERE telegram_id=$1 AND wa_id=$2', [String(tgId), waId]);
      return r.rowCount > 0;
    },
    async listAdmins(tgId) {
      const r = await pool.query('SELECT wa_id FROM wa_admins WHERE telegram_id=$1 ORDER BY created_at', [String(tgId)]);
      return r.rows.map(x => x.wa_id);
    },
    async allowGroup(tgId, groupId, actor) {
      await pool.query(
        'INSERT INTO wa_allowed_groups(telegram_id,group_id,enabled_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [String(tgId), groupId, actor]
      );
    },
    async denyGroup(tgId, groupId) {
      await pool.query('DELETE FROM wa_allowed_groups WHERE telegram_id=$1 AND group_id=$2', [String(tgId), groupId]);
    },
    async isGroupAllowed(tgId, groupId) {
      const r = await pool.query('SELECT 1 FROM wa_allowed_groups WHERE telegram_id=$1 AND group_id=$2', [String(tgId), groupId]);
      return r.rowCount > 0;
    },
    async takeCooldown(tgId, groupId, seconds) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await c.query(
          'SELECT last_used_at FROM wa_cooldowns WHERE telegram_id=$1 AND group_id=$2 FOR UPDATE',
          [String(tgId), groupId]
        );
        const now = Date.now();
        if (r.rowCount) {
          const elapsed = (now - new Date(r.rows[0].last_used_at).getTime()) / 1000;
          if (elapsed < seconds) {
            await c.query('ROLLBACK');
            return { allowed: false, remaining: Math.ceil(seconds - elapsed) };
          }
        }
        await c.query(
          `INSERT INTO wa_cooldowns(telegram_id,group_id,last_used_at) VALUES($1,$2,NOW())
           ON CONFLICT(telegram_id,group_id) DO UPDATE SET last_used_at=NOW()`,
          [String(tgId), groupId]
        );
        await c.query('COMMIT');
        return { allowed: true, remaining: 0 };
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally { c.release(); }
    },
    async close() { await pool.end(); }
  };
}
module.exports = { createDatabase };
