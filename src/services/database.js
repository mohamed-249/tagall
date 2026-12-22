'use strict';
const { Pool } = require('pg');

function createDatabase(config) {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is missing. Configure PostgreSQL before starting.');
  const pool = new Pool({ connectionString: config.databaseUrl, ssl: config.pgSsl ? { rejectUnauthorized: true } : false });
  async function init() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admins (
        wa_id TEXT PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS allowed_groups (
        group_id TEXT PRIMARY KEY,
        enabled_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS command_cooldowns (
        group_id TEXT PRIMARY KEY,
        last_used_at TIMESTAMPTZ NOT NULL
      );
    `);
  }
  return {
    pool,
    init,
    async addAdmin(id) { await pool.query('INSERT INTO admins(wa_id) VALUES($1) ON CONFLICT DO NOTHING', [id]); },
    async removeAdmin(id) { await pool.query('DELETE FROM admins WHERE wa_id=$1', [id]); },
    async isAdmin(id) { const r = await pool.query('SELECT 1 FROM admins WHERE wa_id=$1', [id]); return r.rowCount > 0; },
    async listAdmins() { const r = await pool.query('SELECT wa_id FROM admins ORDER BY created_at'); return r.rows.map(x => x.wa_id); },
    async allowGroup(id, actor) { await pool.query('INSERT INTO allowed_groups(group_id, enabled_by) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, actor]); },
    async denyGroup(id) { await pool.query('DELETE FROM allowed_groups WHERE group_id=$1', [id]); },
    async isGroupAllowed(id) { const r = await pool.query('SELECT 1 FROM allowed_groups WHERE group_id=$1', [id]); return r.rowCount > 0; },
    async takeCooldown(id, seconds) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query('SELECT last_used_at FROM command_cooldowns WHERE group_id=$1 FOR UPDATE', [id]);
        const now = Date.now();
        if (result.rowCount && now - new Date(result.rows[0].last_used_at).getTime() < seconds * 1000) {
          const remaining = Math.ceil(seconds - (now - new Date(result.rows[0].last_used_at).getTime()) / 1000);
          await client.query('ROLLBACK');
          return { allowed: false, remaining };
        }
        await client.query(`INSERT INTO command_cooldowns(group_id,last_used_at) VALUES($1,NOW()) ON CONFLICT(group_id) DO UPDATE SET last_used_at=NOW()`, [id]);
        await client.query('COMMIT');
        return { allowed: true, remaining: 0 };
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    async close() { await pool.end(); }
  };
}
module.exports = { createDatabase };
