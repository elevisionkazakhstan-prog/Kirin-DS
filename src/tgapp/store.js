'use strict';
// Хранилище Telegram-бота и Mini App: пользователи, доступы, сессии (память), поиски, рассылки.
const crypto = require('crypto');
const { db } = require('../db');

db.exec(`
CREATE TABLE IF NOT EXISTS tg_users (
  id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE NOT NULL, username TEXT, first_name TEXT, last_name TEXT,
  role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active', created_at TEXT DEFAULT (datetime('now')), last_seen TEXT
);
CREATE TABLE IF NOT EXISTS tg_invites (
  code TEXT PRIMARY KEY, created_by INTEGER, note TEXT, used_by INTEGER, used_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tg_sessions (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT 'Новый поиск', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tg_messages (
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, user_id INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, intent TEXT, search_id TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tg_searches (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, session_id TEXT, kind TEXT, query TEXT, params TEXT, status TEXT DEFAULT 'running',
  progress TEXT, result TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')), finished_at TEXT
);
CREATE TABLE IF NOT EXISTS tg_mailings (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, search_id TEXT, text TEXT, total INTEGER, sent INTEGER, failed INTEGER, log TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_tg_messages_session ON tg_messages(session_id, id);
CREATE INDEX IF NOT EXISTS ix_tg_searches_user ON tg_searches(user_id, created_at);
`);

const q = (sql, ...a) => db.prepare(sql);
const now = () => new Date().toISOString();
const uid = (n = 8) => crypto.randomBytes(n).toString('hex');
const bool = v => (v ? 1 : 0);

function user(userId, info = {}) {
  let row = db.prepare('SELECT * FROM tg_users WHERE user_id = ?').get(userId);
  if (!row) {
    const count = db.prepare('SELECT COUNT(*) n FROM tg_users').get().n;
    const ownerEnv = String(process.env.OWNER_TG_ID || '').split(',').map(s => Number(s.trim())).filter(Boolean);
    const isOwner = ownerEnv.length ? ownerEnv.includes(Number(userId)) : count === 0;
    db.prepare('INSERT INTO tg_users(user_id, username, first_name, last_name, role, status, last_seen) VALUES(?,?,?,?,?,?,?)')
      .run(userId, info.username || '', info.first_name || '', info.last_name || '', isOwner ? 'owner' : 'user', isOwner ? 'active' : (process.env.ALLOW_ALL === '1' ? 'active' : 'pending'), now());
    row = db.prepare('SELECT * FROM tg_users WHERE user_id = ?').get(userId);
  } else {
    const patch = {};
    for (const k of ['username', 'first_name', 'last_name']) if (info[k] != null && info[k] !== row[k]) patch[k] = info[k];
    if (Object.keys(patch).length) db.prepare(`UPDATE tg_users SET ${Object.keys(patch).map(k => k + '=?').join(',')} WHERE user_id=?`).run(...Object.values(patch), userId);
    db.prepare('UPDATE tg_users SET last_seen=? WHERE user_id=?').run(now(), userId);
    row = db.prepare('SELECT * FROM tg_users WHERE user_id = ?').get(userId);
  }
  return row;
}
const getUser = userId => db.prepare('SELECT * FROM tg_users WHERE user_id = ?').get(userId);
const setStatus = (userId, status) => db.prepare('UPDATE tg_users SET status=? WHERE user_id=?').run(status, userId);
const setRole = (userId, role) => db.prepare('UPDATE tg_users SET role=? WHERE user_id=?').run(role, userId);
const listUsers = () => db.prepare('SELECT * FROM tg_users ORDER BY created_at DESC').all();

function invite(createdBy, note) {
  const code = crypto.randomBytes(6).toString('base64url');
  db.prepare('INSERT INTO tg_invites(code, created_by, note) VALUES(?,?,?)').run(code, createdBy, note || '');
  return code;
}
function useInvite(code, userId) {
  const row = db.prepare('SELECT * FROM tg_invites WHERE code = ?').get(code);
  if (!row) return false;
  if (row.used_by) return Number(row.used_by) === Number(userId);
  db.prepare('UPDATE tg_invites SET used_by=?, used_at=? WHERE code=?').run(userId, now(), code);
  return true;
}
const invites = () => db.prepare('SELECT * FROM tg_invites ORDER BY created_at DESC LIMIT 50').all();

function session(userId, id) {
  if (id) {
    const s = db.prepare('SELECT * FROM tg_sessions WHERE id = ? AND user_id = ?').get(id, userId);
    if (s) return s;
  }
  const sid = uid(8);
  db.prepare('INSERT INTO tg_sessions(id, user_id, title) VALUES(?,?,?)').run(sid, userId, 'Новый поиск');
  return db.prepare('SELECT * FROM tg_sessions WHERE id = ?').get(sid);
}
const sessions = userId => db.prepare('SELECT s.*, (SELECT COUNT(*) FROM tg_searches x WHERE x.session_id = s.id) searches FROM tg_sessions s WHERE s.user_id = ? ORDER BY s.updated_at DESC LIMIT 30').all(userId);
const patchSession = (id, patch) => { const p = { ...patch, updated_at: now() }; db.prepare(`UPDATE tg_sessions SET ${Object.keys(p).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(p), id); };
const messages = sessionId => db.prepare('SELECT * FROM tg_messages WHERE session_id = ? ORDER BY id').all(sessionId);
function addMessage(sessionId, userId, role, text, extra = {}) {
  const r = db.prepare('INSERT INTO tg_messages(session_id, user_id, role, text, intent, search_id) VALUES(?,?,?,?,?,?)').run(sessionId, userId, role, String(text || ''), extra.intent || null, extra.search_id || null);
  db.prepare('UPDATE tg_sessions SET updated_at=? WHERE id=?').run(now(), sessionId);
  return r.lastInsertRowid;
}

function createSearch({ userId, sessionId, kind, query, params }) {
  const id = uid(8);
  db.prepare('INSERT INTO tg_searches(id, user_id, session_id, kind, query, params, status, progress) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, userId, sessionId || null, kind, query, JSON.stringify(params || {}), 'running', JSON.stringify({ stage: 'Начинаю поиск', done: 0, total: 0 }));
  return id;
}
function progress(id, upd) { const s = getSearch(id); if (!s) return; db.prepare('UPDATE tg_searches SET progress=? WHERE id=?').run(JSON.stringify({ ...(typeof s.progress === 'string' ? JSON.parse(s.progress || '{}') : (s.progress || {})), ...upd }), id); }
function finishSearch(id, { status, result, error }) {
  db.prepare('UPDATE tg_searches SET status=?, result=?, error=?, finished_at=? WHERE id=?').run(status, result ? JSON.stringify(result) : null, error || null, now(), id);
}
function getSearch(id) {
  const s = db.prepare('SELECT * FROM tg_searches WHERE id = ?').get(id);
  if (!s) return null;
  return { ...s, params: s.params ? JSON.parse(s.params) : {}, progress: s.progress ? JSON.parse(s.progress) : {}, result: s.result ? JSON.parse(s.result) : null };
}
const searches = (userId, sessionId) => db.prepare('SELECT id, kind, query, status, created_at, result FROM tg_searches WHERE user_id = ?' + (sessionId ? ' AND session_id = ?' : '') + ' ORDER BY created_at DESC LIMIT 30')
  .all(...(sessionId ? [userId, sessionId] : [userId])).map(s => ({ id: s.id, kind: s.kind, query: s.query, status: s.status, created_at: s.created_at, contacts: (s.result ? JSON.parse(s.result).contacts || [] : []).length }));

function saveMailing(row) {
  const r = db.prepare('INSERT INTO tg_mailings(user_id, search_id, text, total, sent, failed, log) VALUES(?,?,?,?,?,?,?)').run(row.user_id, row.search_id || null, row.text || '', row.total || 0, row.sent || 0, row.failed || 0, JSON.stringify(row.log || []));
  db.prepare('UPDATE tg_sessions SET updated_at=? WHERE id=(SELECT session_id FROM tg_searches WHERE id=?)').run(now(), row.search_id || '');
  return r.lastInsertRowid;
}
const mailings = userId => db.prepare('SELECT * FROM tg_mailings WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(userId);
// поиски, которые остались «running» после перезапуска сервиса
function runningSearches(minutes = 30) {
  return db.prepare("SELECT * FROM tg_searches WHERE status = 'running' AND created_at >= datetime('now', ?) ORDER BY created_at").all('-' + Number(minutes) + ' minutes')
    .map(s => ({ ...s, params: s.params ? JSON.parse(s.params) : {}, progress: s.progress ? JSON.parse(s.progress) : {} }));
}

module.exports = { user, getUser, setStatus, setRole, listUsers, invite, useInvite, invites, session, sessions, patchSession, messages, addMessage, createSearch, progress, finishSearch, getSearch, searches, saveMailing, mailings, runningSearches, uid, now, bool };
