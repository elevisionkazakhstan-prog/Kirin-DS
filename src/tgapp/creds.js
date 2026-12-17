'use strict';
// Настройки, которые владелец может задать прямо в приложении (ключи лежат в базе, не в коде).
const { db } = require('../db');
db.exec(`CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT DEFAULT (datetime('now')))`);

function get(key, fallback = '') {
  try { const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key); if (r && r.value != null && r.value !== '') return r.value; } catch { /* нет таблицы */ }
  const envName = { gemini_key: 'GEMINI_API_KEY', deepseek_key: 'DEEPSEEK_API_KEY', green_id: 'GREEN_ID_INSTANCE', green_token: 'GREEN_API_TOKEN' }[key];
  if (envName && process.env[envName]) return process.env[envName];
  if (key === 'gemini_key' && process.env.GOOGLE_API_KEY) return process.env.GOOGLE_API_KEY;
  return fallback;
}
function set(key, value) { db.prepare('INSERT INTO app_settings(key, value, updated_at) VALUES(?,?,datetime(\'now\')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').run(key, String(value == null ? '' : value)); }
function mask(v) { v = String(v || ''); return !v ? '' : v.length <= 8 ? '••••' : v.slice(0, 4) + '••••' + v.slice(-4); }
function all() { return { gemini: !!get('gemini_key'), deepseek: !!get('deepseek_key'), green: !!(get('green_id') && get('green_token')), geminiMask: mask(get('gemini_key')), deepseekMask: mask(get('deepseek_key')), greenId: get('green_id'), greenMask: mask(get('green_token')) }; }
module.exports = { get, set, all, mask };
