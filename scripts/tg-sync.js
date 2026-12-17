'use strict';
// Синхронизация CRM (лиды, встречи, диалоги) с Telegram Mini App.
// Запуск: node scripts/tg-sync.js [--push-only]
const crypto = require('crypto');
const config = require('../src/config');
const { db, getSetting, setSetting } = require('../src/db');
require('../src/leads');

const OWNER_ID = Number(process.env.TG_OWNER_ID || 399824123);
const STAGES = new Set(['new', 'contacted', 'replied', 'qualified', 'meeting_set', 'meeting_done', 'client', 'lost', 'opted_out', 'paused']);
const M_STATUS = new Set(['planned', 'done', 'no_show', 'moved', 'cancelled']);

function apiBase() {
  const s = getSetting('tgapp') || {};
  return (process.env.TGAPP_URL || s.url || '').replace(/\/+$/, '');
}

function initData() {
  const token = (config.telegram && config.telegram.token) || process.env.TELEGRAM_BOT_TOKEN || '';
  if (!token) throw new Error('Нет токена бота: TELEGRAM_BOT_TOKEN в настройках');
  const authDate = Math.floor(Date.now() / 1000);
  const params = {
    auth_date: String(authDate),
    query_id: 'AA' + crypto.randomBytes(7).toString('hex'),
    user: JSON.stringify({ id: OWNER_ID, first_name: 'Owner', username: '' }),
  };
  const check = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  params.hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return Object.keys(params).map(k => `${k}=${encodeURIComponent(params[k])}`).join('&');
}

let _init = null;
async function call(name, input) {
  const base = apiBase();
  if (!base) throw new Error('Не указан адрес Mini App: запустите приложение и укажите адрес в «Диалогах» → Настройки');
  if (!_init) _init = initData();
  const res = await fetch(`${base}/api/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': _init },
    body: JSON.stringify(input || {}),
  });
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok || !body || body.ok === false) {
    const msg = (body && (body.description || body.error)) || `HTTP ${res.status}`;
    throw new Error(`TGApp ${name}: ${msg}`);
  }
  return body.result;
}

async function listAll(table) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const r = await call('tableList', { table, offset, limit: 100 });
    out.push(...r.rows);
    if (!r.rows.length || out.length >= r.total) break;
  }
  return out;
}

function hash(v) { return crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16); }
function clip(s, n) { return (s == null ? '' : String(s)).slice(0, n); }
function whenLabel(iso) {
  if (!iso) return '';
  const d = new Date(/Z|\+/.test(iso) ? iso : iso.replace(' ', 'T') + 'Z');
  if (isNaN(d)) return iso;
  return d.toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function prettyPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '7') return `+7 ${d.slice(1, 4)} ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9)}`;
  return p || '';
}

function leadValues() {
  const rows = db.prepare(`
    SELECT l.id, l.name, l.niche, l.city, l.website, l.grade, l.score, l.main_name, l.main_role, l.bot_phone, l.data,
           (SELECT stage FROM contacts WHERE id = COALESCE(l.dm_contact_id, l.contact_id)) AS stage
    FROM leads l ORDER BY l.id DESC LIMIT 150`).all();
  return rows.map(l => {
    let data = {}; try { data = JSON.parse(l.data); } catch {}
    const about = [];
    if (data.address) about.push(data.address);
    if (data.budget && data.budget.summary) about.push('Бюджет: ' + data.budget.summary);
    else if (l.budget_level) about.push('Бюджет: ' + l.budget_level);
    if (data.units && data.units.total) about.push('Точек: ' + data.units.total);
    if (data.employees) about.push('Сотрудников: ' + data.employees);
    if (data.rating) about.push(`Рейтинг ${data.rating} (${data.reviews || 0} отзывов)`);
    if (data.emails && data.emails.length) about.push('Email: ' + data.emails.slice(0, 3).join(', '));
    if (data.contact_quality) about.push('Контакты: ' + data.contact_quality);
    return {
      company: clip(l.name, 200), niche: clip(l.niche, 60), city: clip(l.city, 60),
      website: clip(l.website || data.website || '', 300), grade: clip(l.grade || '', 8), score: l.score || 0,
      person: clip(l.main_name || '', 150), role: clip(l.main_role || '', 150),
      phone: clip(prettyPhone(l.bot_phone), 60), stage: clip(l.stage || '', 40),
      about: clip(about.join('\n'), 4000),
    };
  });
}

function meetingValues() {
  const rows = db.prepare(`
    SELECT m.id, m.starts_at, m.format, m.place, m.status, m.outcome, c.name contact_name, c.company, c.phone, c.position,
           (SELECT name FROM managers WHERE id = m.manager_id) AS manager
    FROM meetings m JOIN contacts c ON c.id = m.contact_id ORDER BY m.starts_at DESC LIMIT 100`).all();
  return rows.map(m => ({
    company: clip(m.company || m.contact_name || prettyPhone(m.phone), 200),
    person: clip(m.contact_name || '', 150), phone: clip(prettyPhone(m.phone), 60),
    when: clip(whenLabel(m.starts_at), 60), format: clip(m.format || '', 20),
    place: clip(m.place || '', 300), manager: clip(m.manager || '', 100),
    status: M_STATUS.has(m.status) ? m.status : 'planned', outcome: clip(m.outcome || '', 1000),
  }));
}

function dialogValues() {
  const rows = db.prepare(`
    SELECT c.id, c.name, c.company, c.phone, c.stage, c.summary, c.opted_out, c.bot_paused,
           (SELECT MAX(created_at) FROM messages WHERE contact_id = c.id) AS last_at
    FROM contacts c WHERE last_at IS NOT NULL ORDER BY last_at DESC LIMIT 80`).all();
  return rows.map(c => {
    const msgs = db.prepare(`SELECT direction, text, created_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 14`).all(c.id).reverse();
    const dialog = msgs.map(m => `${m.direction === 'in' ? 'Клиент' : 'Мы'}: ${String(m.text || '').slice(0, 600)}`).join('\n');
    const status = c.opted_out ? 'Отписался' : c.bot_paused ? 'Ведёт человек' : c.stage === 'qualified' ? 'Заинтересован' : c.stage === 'meeting_set' ? 'Назначена встреча' : c.stage === 'client' ? 'Клиент' : c.stage === 'lost' ? 'Отказ' : '';
    return {
      title: clip(c.company || c.name || prettyPhone(c.phone), 200), phone: clip(prettyPhone(c.phone), 60),
      stage: clip(c.stage || '', 40), status: clip(status, 60), summary: clip(c.summary || '', 1000),
      dialog: clip(dialog, 4000), last_at: clip(whenLabel(c.last_at), 20),
    };
  });
}

async function syncTable(table, values) {
  const state = getSetting('tgapp_state') || {};
  const st = state[table] || (state[table] = { map: {}, hash: {} });
  const remote = await listAll(table);
  const byId = new Map(remote.map(r => [r.id, r]));
  let ins = 0, upd = 0;

  for (const st0 of Object.values(st.map)) {
    if (!byId.has(st0.id)) { delete st.hash[st0.local]; delete st.map[st0.local]; }
  }
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const local = String(i);
    const h = hash(v);
    const known = st.map[local];
    if (known && !byId.has(known.id)) { delete st.map[local]; delete st.hash[local]; }
    if (st.map[local]) {
      if (st.hash[local] !== h) {
        await call('tableUpdate', { table, id: st.map[local].id, values: v });
        st.hash[local] = h; upd++;
      }
    } else {
      const created = await call('tableInsert', { table, values: v });
      st.map[local] = { id: created.id }; st.hash[local] = h; ins++;
    }
  }
  // убрать сиротские remote-строки, если локальных стало меньше
  const keep = new Set(Object.values(st.map).map(x => x.id));
  for (const r of remote) if (!keep.has(r.id)) await call('tableDelete', { table, id: r.id });
  setSetting('tgapp_state', state);
  return { ins, upd };
}

async function syncLeads() {
  const values = leadValues();
  return syncTable('leads', values);
}

async function syncMeetings() {
  const state = getSetting('tgapp_state') || {};
  const st = state.meetings || (state.meetings = { map: {}, hash: {}, seen: {} });
  const remote = await listAll('meetings');
  const byId = new Map(remote.map(r => [r.id, r]));
  let pulled = 0;

  // 1) Забираем изменения, сделанные в Mini App (статус/итог)
  for (const [localId, info] of Object.entries(st.map)) {
    const r = byId.get(info.id);
    if (!r) continue;
    const seen = st.seen[localId] || 0;
    if (r.updated_at && r.updated_at > seen) {
      try {
        const status = M_STATUS.has(r.status) ? r.status : null;
        const cur = db.prepare('SELECT status, outcome FROM meetings WHERE id = ?').get(Number(localId));
        if (cur && status && (cur.status !== status || (cur.outcome || '') !== (r.outcome || ''))) {
          db.prepare('UPDATE meetings SET status = ?, outcome = ? WHERE id = ?').run(status, r.outcome || null, Number(localId));
          pulled++;
        }
      } catch (e) { console.error('pull meeting', localId, e.message); }
      st.seen[localId] = r.updated_at;
    }
  }
  setSetting('tgapp_state', state);
  if (pulled) db.prepare("INSERT INTO events (type, data) VALUES ('tgapp_sync', ?)").run(JSON.stringify({ pulled }));

  // 2) Отправляем актуальные встречи
  const values = meetingValues();
  const r = await syncTable('meetings', values);
  // запомним updated_at отправленных, чтобы не тянуть их обратно
  const state2 = getSetting('tgapp_state');
  for (const [localId, info] of Object.entries(state2.meetings.map)) {
    const rem = byId.get(info.id);
    if (rem && rem.updated_at) state2.meetings.seen[localId] = Math.max(state2.meetings.seen[localId] || 0, rem.updated_at);
  }
  const fresh = await listAll('meetings');
  const freshById = new Map(fresh.map(x => [x.id, x]));
  for (const [localId, info] of Object.entries(state2.meetings.map)) {
    const rem = freshById.get(info.id);
    if (rem && rem.updated_at) state2.meetings.seen[localId] = rem.updated_at;
  }
  setSetting('tgapp_state', state2);
  return { ...r, pulled };
}

async function syncDialogs() { return syncTable('dialogs', dialogValues()); }

async function syncSettings() {
  const s = getSetting('leads') || {};
  await syncTable('settings', [
    { key: 'company', value: clip('Elevision Media · elevisionmedia.kz', 4000) },
    { key: 'leads_min_grade', value: clip(s.min_grade || 'B', 4000) },
  ]);
}

async function syncAll({ pushOnly = false } = {}) {
  const out = {};
  out.leads = await syncLeads();
  out.meetings = await syncMeetings();
  out.dialogs = await syncDialogs();
  out.settings = await syncSettings();
  out.at = new Date().toISOString();
  setSetting('tgapp_last_sync', out.at);
  return out;
}

module.exports = { syncAll };

if (require.main === module) {
  const cmd = process.argv[2] || 'sync';
  const run = cmd === 'meetings' ? syncMeetings : cmd === 'leads' ? syncLeads : cmd === 'dialogs' ? syncDialogs : () => syncAll();
  run().then(r => { console.log(JSON.stringify(r, null, 2)); process.exit(0); }).catch(e => { console.error('Ошибка:', e.message); process.exit(1); });
}
