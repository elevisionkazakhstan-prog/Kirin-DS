const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');
const defaults = require('./knowledge');

fs.mkdirSync(config.dataDir, { recursive: true });
const db = new Database(path.join(config.dataDir, 'bot.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, source TEXT, created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  name TEXT, company TEXT, position TEXT, segment TEXT, city TEXT, note TEXT,
  list_id INTEGER REFERENCES lists(id) ON DELETE SET NULL,
  stage TEXT NOT NULL DEFAULT 'new',
  scenario TEXT DEFAULT 'sales',
  abc TEXT,
  fields TEXT DEFAULT '{}',          -- что бот узнал: потребность, боли, срок, ЛПР...
  summary TEXT,                      -- краткая выжимка для менеджера
  bot_paused INTEGER DEFAULT 0,      -- 1 = диалог ведёт человек
  needs_human INTEGER DEFAULT 0,     -- бот просит помощи
  needs_human_reason TEXT,
  opted_out INTEGER DEFAULT 0,
  lost_reason TEXT,
  campaign_id INTEGER,
  touch_step INTEGER DEFAULT 0,      -- сколько касаний холодной цепочки сделано
  wa_chat TEXT,                      -- точный идентификатор чата у провайдера (GREEN-API)
  send_fails INTEGER DEFAULT 0,
  nudges INTEGER DEFAULT 0,          -- сколько раз напомнили о себе в замолчавшем диалоге
  next_touch_at TEXT,                -- когда следующее касание (UTC ISO)
  reply_due_at TEXT,                 -- когда ответить на входящие (UTC ISO)
  last_inbound_at TEXT, last_outbound_at TEXT,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_contacts_stage ON contacts(stage);
CREATE INDEX IF NOT EXISTS ix_contacts_due ON contacts(reply_due_at);
CREATE INDEX IF NOT EXISTS ix_contacts_touch ON contacts(next_touch_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,           -- in | out
  author TEXT NOT NULL,              -- client | bot | human | system
  text TEXT NOT NULL,
  template TEXT,
  wa_id TEXT, status TEXT,           -- sent | delivered | read | failed
  error TEXT,
  answered INTEGER DEFAULT 0,        -- для входящих: бот уже ответил
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_messages_contact ON messages(contact_id, id);
CREATE INDEX IF NOT EXISTS ix_messages_wa ON messages(wa_id);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                -- text | template
  payload TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT 'bot',
  send_at TEXT NOT NULL,
  sent INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_outbox_due ON outbox(sent, send_at);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  list_id INTEGER REFERENCES lists(id) ON DELETE SET NULL,
  scenario TEXT NOT NULL DEFAULT 'sales',   -- sales | partners | zhk | revive
  chain TEXT NOT NULL,                      -- JSON: [{day, template}]
  daily_limit INTEGER DEFAULT 50,
  status TEXT DEFAULT 'draft',              -- draft | running | paused | done
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS managers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  telegram_chat_id TEXT,
  work_days TEXT DEFAULT '1,2,3,4,5',       -- 1=пн
  work_from TEXT DEFAULT '10:00',
  work_to TEXT DEFAULT '18:00',
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  manager_id INTEGER REFERENCES managers(id) ON DELETE SET NULL,
  starts_at TEXT NOT NULL,                  -- UTC ISO
  format TEXT DEFAULT 'online',             -- online | offline
  place TEXT,
  status TEXT DEFAULT 'planned',            -- planned | done | no_show | moved | cancelled
  outcome TEXT,
  reminded_day INTEGER DEFAULT 0, reminded_hour INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_meetings_start ON meetings(starts_at);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, contact_id INTEGER, type TEXT NOT NULL, data TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_events_type ON events(type, created_at);
`);

// миграции для баз, созданных прежними версиями
for (const [table, col, def] of [['contacts', 'nudges', 'INTEGER DEFAULT 0'], ['contacts', 'send_fails', 'INTEGER DEFAULT 0'], ['contacts', 'wa_chat', 'TEXT'],
  ['contacts', 'step', 'INTEGER DEFAULT 0'], ['contacts', 'bot_hint', 'TEXT'], ['contacts', 'kb_used', 'TEXT']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

// ---------- настройки ----------
const getStmt = db.prepare('SELECT value FROM settings WHERE key = ?');
const setStmt = db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

function getSetting(key) {
  const row = getStmt.get(key);
  if (row) return JSON.parse(row.value);
  return structuredClone(defaults.settings[key]);
}
function setSetting(key, value) { setStmt.run(key, JSON.stringify(value)); }
function allSettings() {
  const out = {};
  for (const k of Object.keys(defaults.settings)) out[k] = getSetting(k);
  return out;
}

// «Живая» панель: любое изменение диалога рассылается подписчикам (Server-Sent Events)
const bus = new (require('events'))(); bus.setMaxListeners(100);
function emitChange(info) { bus.emit('change', info || {}); }

function logEvent(contactId, type, data) {
  emitChange({ contact_id: contactId ?? null, type });
  db.prepare('INSERT INTO events(contact_id, type, data) VALUES(?,?,?)').run(contactId ?? null, type, data ? JSON.stringify(data) : null);
}

function touchContact(id, patch) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  const sets = keys.map(k => `${k} = @${k}`).join(', ');
  db.prepare(`UPDATE contacts SET ${sets}, updated_at = datetime('now') WHERE id = @id`).run({ ...patch, id });
  emitChange({ contact_id: Number(id) });
}

module.exports = { db, getSetting, setSetting, allSettings, logEvent, touchContact, bus, emitChange };
