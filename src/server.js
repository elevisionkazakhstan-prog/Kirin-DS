const path = require('path');
const crypto = require('crypto');
const express = require('express');
const config = require('./config');
const { db, getSetting, setSetting, allSettings, logEvent, touchContact } = require('./db');
const defaults = require('./knowledge');
const wa = require('./whatsapp');
const engine = require('./engine');
const importer = require('./importer');
const { freeSlots } = require('./slots');
const { normalizePhone, iso, humanDate } = require('./util');
const { safeJson } = require('./prompt');
const scenarios = require('./scenarios');
const kb = require('./kb');
const { bus } = require('./db');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // за HTTPS-прокси (Caddy, nginx)
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});

// ---------- вебхук WhatsApp ----------
app.get('/webhook', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.wa.verifyToken) return res.send(req.query['hub.challenge']);
  res.sendStatus(403);
});
async function handleParsed(parsed) {
  for (const s of parsed.statuses) await engine.recordStatus(s);
  for (const m of parsed.messages) await engine.recordInbound(m);
  // «эхо» нашего же сообщения может прийти раньше, чем мы записали его id: проверяем с задержкой
  for (const m of parsed.echoes) setTimeout(() => { try { engine.recordEcho(m); } catch (e) { logEvent(null, 'webhook_error', { message: e.message }); } }, 8000).unref?.();
}
app.post('/webhook', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  if (config.isWazzup()) return res.sendStatus(404);
  if (!wa.verifySignature(req.body, req.get('x-hub-signature-256'), req.get('authorization'))) return res.sendStatus(401);
  res.sendStatus(200); // Meta ждёт быстрый ответ
  try { await handleParsed(wa.parseWebhook(JSON.parse(req.body.toString('utf8')))); }
  catch (e) { logEvent(null, 'webhook_error', { message: e.message }); }
});
// Wazzup не подписывает вебхуки, поэтому секрет зашит в адрес
app.post('/webhook/wazzup/:secret', express.json({ limit: '5mb' }), async (req, res) => {
  const a = Buffer.from(String(req.params.secret)), b = Buffer.from(config.wa.webhookSecret || '-');
  if (!config.isWazzup() || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);
  res.sendStatus(200); // на проверочный {test:true} тоже отвечаем 200
  try {
    const wz = require('./wazzup');
    await wz.channel().catch(() => null); // чтобы отличать свой канал от остальных каналов аккаунта
    await handleParsed(wz.parseWebhook(req.body || {}));
  }
  catch (e) { logEvent(null, 'webhook_error', { message: e.message }); }
});

app.use(express.json({ limit: '90mb' })); // материалы сценариев (видео) приходят в base64

// ---------- вход ----------
const sign = v => crypto.createHmac('sha256', config.sessionSecret).update(v).digest('hex');
const cookieVal = req => (req.headers.cookie || '').split(/;\s*/).map(x => x.split('=')).find(([k]) => k === 'evs')?.[1];
function authed(req) {
  if (!config.adminPassword) return true; // пароль не задан — режим разработки
  const v = cookieVal(req); if (!v) return false;
  const [exp, sig] = decodeURIComponent(v).split('.');
  return sig === sign(exp) && Number(exp) > Date.now();
}
const attempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip, a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 5) return res.status(429).json({ error: 'Слишком много попыток. Подождите 15 минут' });
  const ok = config.adminPassword && crypto.timingSafeEqual(Buffer.from(sign(String(req.body.password || ''))), Buffer.from(sign(config.adminPassword)));
  if (!ok) { a.n++; attempts.set(ip, a); return res.status(401).json({ error: 'Неверный пароль' }); }
  attempts.delete(ip);
  const exp = String(Date.now() + 14 * 864e5);
  res.set('Set-Cookie', `evs=${encodeURIComponent(exp + '.' + sign(exp))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${14 * 86400}${req.secure ? '; Secure' : ''}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.set('Set-Cookie', 'evs=; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.use('/api', (req, res, next) => authed(req) ? next() : res.status(401).json({ error: 'Нужно войти' }));

const wrap = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(e => { if (!res.headersSent) res.status(400).json({ error: e.message }); });

const waState = { value: null };

// ---------- сводка ----------
const STAGES = [
  ['new', 'В базе'], ['contacted', 'Написали'], ['replied', 'Ответил'], ['qualified', 'Квалифицирован'],
  ['meeting_set', 'Встреча назначена'], ['meeting_done', 'Встреча прошла'],
  ['nurture', 'Прогрев'], ['silent', 'Не ответил'], ['lost', 'Отказ'], ['optout', 'Не писать'],
];

app.get('/api/overview', wrap((req, res) => {
  const days = Math.min(90, Number(req.query.days) || 7);
  const since = iso(new Date(Date.now() - days * 864e5));
  const count = (sql, ...a) => db.prepare(sql).get(...a).n;
  const stageCounts = Object.fromEntries(db.prepare('SELECT stage, COUNT(*) n FROM contacts GROUP BY stage').all().map(r => [r.stage, r.n]));
  const written = count(`SELECT COUNT(DISTINCT contact_id) n FROM events WHERE type IN ('cold_touch','revive_touch') AND created_at >= ?`, since);
  const firstTouch = count(`SELECT COUNT(DISTINCT contact_id) n FROM events WHERE type IN ('cold_touch','revive_touch') AND created_at >= ? AND (type = 'revive_touch' OR json_extract(data,'$.step') = 0)`, since);
  const repliedFromCold = count(`SELECT COUNT(DISTINCT e.contact_id) n FROM events e JOIN messages m ON m.contact_id = e.contact_id AND m.direction = 'in' AND m.created_at > e.created_at
    WHERE e.type IN ('cold_touch','revive_touch') AND e.created_at >= ?`, since);
  const inbound = count(`SELECT COUNT(*) n FROM events WHERE type = 'inbound_new' AND created_at >= ?`, since);
  const booked = count(`SELECT COUNT(*) n FROM meetings WHERE created_at >= datetime('now', ?)`, `-${days} days`);
  const qualified = count(`SELECT COUNT(DISTINCT contact_id) n FROM events WHERE type = 'bot_decision' AND created_at >= ? AND json_extract(data,'$.stage') IN ('qualified','meeting_set')`, since);
  const done = count(`SELECT COUNT(*) n FROM meetings WHERE status = 'done' AND created_at >= datetime('now', ?)`, `-${days} days`);
  const noShow = count(`SELECT COUNT(*) n FROM meetings WHERE status = 'no_show' AND created_at >= datetime('now', ?)`, `-${days} days`);
  const optouts = count(`SELECT COUNT(*) n FROM events WHERE type = 'opt_out' AND created_at >= ?`, since);
  const failed = count(`SELECT COUNT(*) n FROM messages WHERE status = 'failed' AND created_at >= ?`, since);
  const sentOut = count(`SELECT COUNT(*) n FROM messages WHERE direction = 'out' AND created_at >= ?`, since);
  const needHuman = db.prepare(`SELECT id, name, company, phone, needs_human_reason FROM contacts WHERE needs_human = 1 ORDER BY updated_at DESC LIMIT 20`).all();
  const upcoming = db.prepare(`SELECT m.*, c.name, c.company, c.phone, g.name manager FROM meetings m JOIN contacts c ON c.id = m.contact_id
    LEFT JOIN managers g ON g.id = m.manager_id WHERE m.status = 'planned' AND m.starts_at >= ? ORDER BY m.starts_at LIMIT 8`).all(iso(new Date(Date.now() - 3600e3)));
  const daily = db.prepare(`SELECT substr(created_at,1,10) d,
      SUM(type IN ('cold_touch','revive_touch')) touches, SUM(type = 'meeting_booked') meetings, SUM(type = 'inbound') inbound
    FROM events WHERE created_at >= ? GROUP BY d ORDER BY d`).all(since);
  const lostReasons = db.prepare(`SELECT COALESCE(lost_reason,'без причины') reason, COUNT(*) n FROM contacts WHERE stage IN ('lost','nurture') GROUP BY reason ORDER BY n DESC LIMIT 6`).all();
  const campaigns = db.prepare(`SELECT id, name, status, daily_limit FROM campaigns WHERE status IN ('running','paused') ORDER BY id DESC`).all();
  const lastErrors = db.prepare(`SELECT type, data, created_at FROM events WHERE type IN ('send_error','brain_error','webhook_error','campaigns_auto_paused') ORDER BY id DESC LIMIT 5`).all();

  res.json({
    mode: { sandbox: config.sandbox(), mockBrain: config.mockBrain(), brain: config.mockBrain() ? null : config.brainName(), botEnabled: getSetting('bot_enabled'), telegram: !!config.telegram.token, crm: !!config.crmWebhookUrl, coldAllowed: true, greenLimits: config.isGreen() && !config.sandbox(), waState: waState.value, provider: config.isGreen() ? 'GREEN-API' : config.isWazzup() ? 'Wazzup' : config.is360() ? '360dialog' : 'Meta Cloud API' },
    days, stages: STAGES.map(([k, label]) => ({ key: k, label, n: stageCounts[k] || 0 })),
    funnel: { written: firstTouch || written, replied: repliedFromCold, inbound, qualified, booked, done, noShow },
    health: { optouts, failed, sentOut, optoutRate: written ? optouts / written : 0, failRate: sentOut ? failed / sentOut : 0 },
    needHuman, upcoming: upcoming.map(m => ({ ...m, when: humanDate(m.starts_at) })), daily, lostReasons, campaigns, lastErrors,
  });
}));

// ---------- контакты и диалоги ----------
app.get('/api/contacts', wrap((req, res) => {
  const { stage, q, filter } = req.query;
  const where = [], args = {};
  if (stage) { where.push('c.stage = @stage'); args.stage = stage; }
  if (filter === 'human') where.push('(c.needs_human = 1 OR c.bot_paused = 1)');
  if (filter === 'active') where.push(`c.stage IN ('replied','qualified')`);
  if (filter === 'dialogs') where.push('c.last_inbound_at IS NOT NULL');
  if (q) { where.push('(c.name LIKE @q OR c.company LIKE @q OR c.phone LIKE @q)'); args.q = `%${q}%`; }
  const rows = db.prepare(`SELECT c.*, (SELECT text FROM messages WHERE contact_id = c.id ORDER BY id DESC LIMIT 1) last_text,
      (SELECT COUNT(*) FROM messages WHERE contact_id = c.id AND direction = 'in' AND answered = 0) unread
    FROM contacts c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY COALESCE(c.last_inbound_at, c.last_outbound_at, c.created_at) DESC LIMIT ${Math.min(500, Number(req.query.limit) || 200)}`).all(args);
  res.json(rows.map(r => ({ ...r, fields: safeJson(r.fields) })));
}));

app.get('/api/contacts/:id', wrap((req, res) => {
  const c = engine.getContact(req.params.id);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  const messages = db.prepare('SELECT * FROM messages WHERE contact_id = ? ORDER BY id').all(c.id);
  const meetings = db.prepare(`SELECT m.*, g.name manager FROM meetings m LEFT JOIN managers g ON g.id = m.manager_id WHERE contact_id = ? ORDER BY starts_at DESC`).all(c.id)
    .map(m => ({ ...m, when: humanDate(m.starts_at) }));
  const queued = db.prepare('SELECT COUNT(*) n FROM outbox WHERE contact_id = ? AND sent = 0').get(c.id).n;
  const sc = scenarios.get(c.scenario || 'sales');
  res.json({ ...c, fields: safeJson(c.fields), messages, meetings, windowOpen: engine.windowOpen(c), queued,
    replyPending: !!c.reply_due_at, kb_used: safeJson(c.kb_used || '[]'),
    scenarioInfo: { key: sc.key, name: sc.name, steps: sc.steps.map(s => s.title) },
    firstMessage: scenarios.render(sc.first_message, c) });
}));

const EDITABLE = ['name', 'company', 'position', 'segment', 'city', 'note', 'stage', 'bot_paused', 'needs_human', 'scenario', 'summary', 'lost_reason', 'step'];
app.patch('/api/contacts/:id', wrap((req, res) => {
  const patch = {};
  for (const k of EDITABLE) if (k in req.body) patch[k] = req.body[k];
  if ('bot_paused' in patch) patch.bot_paused = patch.bot_paused ? 1 : 0;
  if ('needs_human' in patch) patch.needs_human = patch.needs_human ? 1 : 0;
  if (patch.stage === 'optout') { patch.opted_out = 1; patch.next_touch_at = null; }
  if (patch.bot_paused === 0) {
    patch.needs_human = 0;
    // вернули боту: если есть неотвеченные — пусть ответит
    const un = db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND direction = 'in' AND answered = 0`).get(req.params.id).n;
    if (un) patch.reply_due_at = iso(new Date(Date.now() + 2000));
  }
  touchContact(req.params.id, patch);
  logEvent(Number(req.params.id), 'contact_edit', patch);
  res.json(engine.getContact(req.params.id));
}));

app.post('/api/contacts/:id/send', wrap(async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) throw new Error('Пустое сообщение');
  const ok = await engine.humanSend(req.params.id, text);
  res.json({ ok });
}));

// Написать первым одному контакту (шаблоном)
app.post('/api/contacts/:id/start', wrap(async (req, res) => {
  res.json({ ok: await engine.startManual(req.params.id, req.body.template || 'cold_1', req.body.scenario, !!req.body.consent, { text: req.body.text }) });
}));

app.post('/api/contacts', wrap((req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) throw new Error('Неверный номер');
  const ex = db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone);
  if (ex) return res.json(engine.getContact(ex.id)); // уже есть — открываем существующий
  const r = db.prepare(`INSERT INTO contacts(phone, name, company, position, segment, note) VALUES(?,?,?,?,?,?)`)
    .run(phone, req.body.name || null, req.body.company || null, req.body.position || null, req.body.segment || null, req.body.note || null);
  res.json(engine.getContact(r.lastInsertRowid));
}));
app.delete('/api/contacts/:id', wrap((req, res) => { db.prepare('DELETE FROM contacts WHERE id = ?').run(req.params.id); res.json({ ok: true }); }));

app.get('/api/export/contacts.csv', wrap((req, res) => {
  const rows = db.prepare('SELECT * FROM contacts ORDER BY id').all();
  const label = Object.fromEntries(STAGES);
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Телефон', 'Имя', 'Компания', 'Должность', 'Сегмент', 'Стадия', 'Категория', 'Выжимка', 'Причина отказа'].map(esc).join(';')];
  for (const r of rows) lines.push(['+' + r.phone, r.name, r.company, r.position, r.segment, label[r.stage] || r.stage, r.abc, r.summary, r.lost_reason].map(esc).join(';'));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="elevision-contacts.csv"' });
  res.send('﻿' + lines.join('\r\n'));
}));

// ---------- базы ----------
app.get('/api/lists', wrap((req, res) => {
  res.json(db.prepare(`SELECT l.*, COUNT(c.id) total, SUM(c.stage = 'new') fresh, SUM(c.stage IN ('replied','qualified')) talking,
      SUM(c.stage IN ('meeting_set','meeting_done')) meetings, SUM(c.opted_out) optout
    FROM lists l LEFT JOIN contacts c ON c.list_id = l.id GROUP BY l.id ORDER BY l.id DESC`).all());
}));
app.post('/api/lists/preview', wrap((req, res) => res.json(importer.preview(req.body.text))));
app.post('/api/lists/import', wrap((req, res) => res.json(importer.importList(req.body))));
// Реанимация: вернуть в работу «не ответил», «отказ», «прогрев» отдельной базой
app.post('/api/lists/revive', wrap((req, res) => {
  const stages = (req.body.stages || ['silent', 'lost', 'nurture']).filter(s => ['silent', 'lost', 'nurture', 'meeting_done'].includes(s));
  const olderDays = Number(req.body.older_than_days ?? 30);
  const list = db.prepare('INSERT INTO lists(name, source) VALUES(?, ?)').run(req.body.name || 'Реанимация ' + new Date().toLocaleDateString('ru-RU'), 'revive');
  const r = db.prepare(`UPDATE contacts SET list_id = ?, stage = 'new', campaign_id = NULL, touch_step = 0, next_touch_at = NULL, scenario = 'revive'
    WHERE opted_out = 0 AND stage IN (${stages.map(() => '?').join(',')}) AND COALESCE(last_outbound_at, updated_at) < ?`)
    .run(list.lastInsertRowid, ...stages, iso(new Date(Date.now() - olderDays * 864e5)));
  res.json({ list_id: list.lastInsertRowid, moved: r.changes });
}));
app.delete('/api/lists/:id', wrap((req, res) => {
  db.prepare(`DELETE FROM contacts WHERE list_id = ? AND stage = 'new' AND last_inbound_at IS NULL`).run(req.params.id);
  db.prepare('DELETE FROM lists WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
}));

// ---------- кампании ----------
function coldGuard() { /* рассылка по базе разрешена для всех каналов; ограничения GREEN-API — в engine.campaignTick */ }
app.get('/api/campaigns', wrap((req, res) => {
  const rows = db.prepare(`SELECT k.*, l.name list_name,
      (SELECT COUNT(*) FROM contacts WHERE list_id = k.list_id AND stage = 'new' AND opted_out = 0) queue,
      (SELECT COUNT(*) FROM contacts WHERE campaign_id = k.id) touched,
      (SELECT COUNT(*) FROM contacts WHERE campaign_id = k.id AND last_inbound_at IS NOT NULL) replied,
      (SELECT COUNT(*) FROM meetings m JOIN contacts c ON c.id = m.contact_id WHERE c.campaign_id = k.id) meetings,
      (SELECT COUNT(*) FROM contacts WHERE campaign_id = k.id AND opted_out = 1) optout
    FROM campaigns k LEFT JOIN lists l ON l.id = k.list_id ORDER BY k.id DESC`).all();
  res.json(rows.map(r => ({ ...r, chain: JSON.parse(r.chain) })));
}));
app.post('/api/campaigns', wrap((req, res) => {
  const scenario = req.body.scenario || 'sales';
  const scRow = db.prepare('SELECT status FROM scenarios WHERE key = ?').get(scenario);
  if (!scRow) throw new Error('Сценарий не найден');
  if (scRow.status !== 'live') throw new Error('Этот сценарий ещё не одобрен. Протестируйте его и нажмите «Одобрить»');
  if (scenarios.get(scenario).type === 'inbound') throw new Error('Это сценарий для входящих: для рассылки выберите исходящий или универсальный');
  const chain = req.body.chain?.length ? req.body.chain : (defaults.chains[scenario] || defaults.chains.sales);
  if (!req.body.list_id) throw new Error('Выберите базу');
  if (req.body.start) coldGuard();
  const r = db.prepare('INSERT INTO campaigns(name, list_id, scenario, chain, daily_limit, status) VALUES(?,?,?,?,?,?)')
    .run(req.body.name || 'Кампания', req.body.list_id, scenario, JSON.stringify(chain), Number(req.body.daily_limit) || 50, req.body.start ? 'running' : 'draft');
  res.json({ id: r.lastInsertRowid });
}));
app.patch('/api/campaigns/:id', wrap((req, res) => {
  const k = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(req.params.id);
  if (!k) throw new Error('Нет такой кампании');
  const status = req.body.status ?? k.status;
  if (status === 'running' && k.status !== 'running') coldGuard();
  db.prepare('UPDATE campaigns SET name = ?, daily_limit = ?, status = ?, chain = ? WHERE id = ?')
    .run(req.body.name ?? k.name, Number(req.body.daily_limit ?? k.daily_limit), status, req.body.chain ? JSON.stringify(req.body.chain) : k.chain, k.id);
  logEvent(null, 'campaign_' + status, { id: k.id });
  res.json({ ok: true });
}));
app.delete('/api/campaigns/:id', wrap((req, res) => {
  // кому ещё не писали — возвращаем в базу; начатые цепочки останавливаем
  db.prepare(`UPDATE contacts SET campaign_id = NULL, next_touch_at = NULL WHERE campaign_id = ? AND stage = 'new'`).run(req.params.id);
  db.prepare(`UPDATE contacts SET next_touch_at = NULL WHERE campaign_id = ? AND stage = 'contacted'`).run(req.params.id);
  db.prepare('DELETE FROM campaigns WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
}));

// ---------- встречи и менеджеры ----------
app.get('/api/meetings', wrap((req, res) => {
  const rows = db.prepare(`SELECT m.*, c.name, c.company, c.phone, c.summary, c.fields, g.name manager FROM meetings m
    JOIN contacts c ON c.id = m.contact_id LEFT JOIN managers g ON g.id = m.manager_id
    WHERE m.starts_at >= ? ORDER BY m.starts_at`).all(iso(new Date(Date.now() - (Number(req.query.past_days) || 14) * 864e5)));
  res.json(rows.map(r => ({ ...r, fields: safeJson(r.fields), when: humanDate(r.starts_at) })));
}));
app.patch('/api/meetings/:id', wrap(async (req, res) => {
  if (req.body.status) await engine.meetingOutcome(Number(req.params.id), req.body.status, req.body.outcome);
  if (req.body.manager_id !== undefined) db.prepare('UPDATE meetings SET manager_id = ? WHERE id = ?').run(req.body.manager_id || null, req.params.id);
  res.json({ ok: true });
}));
app.get('/api/slots', wrap((req, res) => res.json(freeSlots(12))));

app.get('/api/managers', wrap((req, res) => res.json(db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM meetings WHERE manager_id = g.id AND status = 'planned' AND starts_at >= datetime('now')) upcoming FROM managers g ORDER BY id`).all())));
app.post('/api/managers', wrap((req, res) => {
  const b = req.body; if (!b.name) throw new Error('Имя обязательно');
  const r = db.prepare('INSERT INTO managers(name, phone, telegram_chat_id, work_days, work_from, work_to) VALUES(?,?,?,?,?,?)')
    .run(b.name, b.phone || null, b.telegram_chat_id || null, b.work_days || '1,2,3,4,5', b.work_from || '10:00', b.work_to || '18:00');
  res.json({ id: r.lastInsertRowid });
}));
app.patch('/api/managers/:id', wrap((req, res) => {
  const g = db.prepare('SELECT * FROM managers WHERE id = ?').get(req.params.id); const b = { ...g, ...req.body };
  db.prepare('UPDATE managers SET name=?, phone=?, telegram_chat_id=?, work_days=?, work_from=?, work_to=?, active=? WHERE id=?')
    .run(b.name, b.phone, b.telegram_chat_id, b.work_days, b.work_from, b.work_to, b.active ? 1 : 0, g.id);
  res.json({ ok: true });
}));
app.delete('/api/managers/:id', wrap((req, res) => { db.prepare('UPDATE managers SET active = 0 WHERE id = ?').run(req.params.id); res.json({ ok: true }); }));

// ---------- настройки ----------
app.get('/api/settings', wrap((req, res) => res.json({ settings: allSettings(), defaults: defaults.settings, scenarios: defaults.scenarios, chains: defaults.chains, stages: STAGES })));
app.put('/api/settings', wrap((req, res) => {
  for (const [k, v] of Object.entries(req.body || {})) {
    if (!(k in defaults.settings)) continue;
    setSetting(k, v);
  }
  logEvent(null, 'settings_changed', { keys: Object.keys(req.body || {}) });
  res.json(allSettings());
}));
app.post('/api/settings/reset', wrap((req, res) => {
  const key = req.body.key; if (!(key in defaults.settings)) throw new Error('Нет такой настройки');
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  res.json(allSettings());
}));

// ---------- живой поток: панель обновляется сама ----------
app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  let pending = new Set(), scopes = new Set(), timer = null;
  const flush = () => { timer = null; res.write(`data: ${JSON.stringify({ contacts: [...pending], scopes: [...scopes] })}\n\n`); pending = new Set(); scopes = new Set(); };
  const on = info => { if (info.contact_id) pending.add(info.contact_id); if (info.scope) scopes.add(info.scope); if (!timer) timer = setTimeout(flush, 400); };
  bus.on('change', on);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { bus.off('change', on); clearInterval(ping); clearTimeout(timer); });
});

// Лента: последние сообщения по всем диалогам
app.get('/api/live', wrap((req, res) => {
  const rows = db.prepare(`SELECT m.id, m.contact_id, m.direction, m.author, m.text, m.status, m.created_at, c.name, c.company, c.phone, c.stage, c.bot_paused, c.needs_human
    FROM messages m JOIN contacts c ON c.id = m.contact_id ORDER BY m.id DESC LIMIT ?`).all(Math.min(200, Number(req.query.limit) || 60));
  const since = iso(new Date(new Date().setHours(0, 0, 0, 0)));
  const n = sql => db.prepare(sql).get(since).n;
  res.json({
    feed: rows,
    today: {
      dialogs: n(`SELECT COUNT(DISTINCT contact_id) n FROM messages WHERE created_at >= ?`),
      inbound: n(`SELECT COUNT(*) n FROM messages WHERE direction = 'in' AND created_at >= ?`),
      bot: n(`SELECT COUNT(*) n FROM messages WHERE author = 'bot' AND status != 'failed' AND created_at >= ?`),
      first: n(`SELECT COUNT(*) n FROM events WHERE type = 'cold_touch' AND json_extract(data,'$.step') = 0 AND created_at >= ?`),
      meetings: n(`SELECT COUNT(*) n FROM events WHERE type = 'meeting_booked' AND created_at >= ?`),
    },
    thinking: db.prepare(`SELECT id, name, phone FROM contacts WHERE reply_due_at IS NOT NULL`).all(),
  });
}));

// ---------- сценарии (скрипты продаж) ----------
app.get('/api/scenarios', wrap((req, res) => res.json({ scenarios: scenarios.list().map(s => ({ ...s, files: db.prepare('SELECT COUNT(*) n FROM scenario_files WHERE scenario = ?').get(s.key).n })),
  inbound: getSetting('inbound_scenario'), outbound: getSetting('outbound_scenario'), types: scenarios.TYPES,
  usage: Object.fromEntries(db.prepare(`SELECT scenario, COUNT(*) n FROM contacts WHERE stage IN ('contacted','replied','qualified') GROUP BY scenario`).all().map(r => [r.scenario, r.n])) })));
app.get('/api/scenarios/:key', wrap((req, res) => {
  const d = scenarios.getDraft(req.params.key); if (!d) throw new Error('Сценарий не найден');
  res.json({ ...d, live: scenarios.get(req.params.key), history: scenarios.history(req.params.key) });
}));
// Сохранить черновик (бот в работе его не видит)
app.put('/api/scenarios/:key', wrap((req, res) => { const r = scenarios.saveDraft(req.params.key, req.body); res.json(r); }));
// Одобрить: черновик становится рабочим сценарием
app.post('/api/scenarios/:key/approve', wrap((req, res) => { const r = scenarios.approve(req.params.key); logEvent(null, 'scenario_approved', { key: req.params.key, name: r.name }); res.json(r); }));
app.post('/api/scenarios/:key/discard', wrap((req, res) => { scenarios.discardDraft(req.params.key); res.json(scenarios.getDraft(req.params.key)); }));
// Тест сценария: бот отвечает в тестовом чате, в WhatsApp ничего не уходит
app.post('/api/scenarios/:key/test', wrap(async (req, res) => {
  const sc = req.body.version === 'live' ? scenarios.get(req.params.key) : scenarios.getDraft(req.params.key);
  if (!sc) throw new Error('Сценарий не найден');
  const turns = (req.body.turns || []).map(t => ({ role: t.role === 'client' ? 'user' : 'assistant', content: String(t.text || '') })).filter(t => t.content);
  const contact = { id: null, phone: '77000000000', name: req.body.client?.name || '', company: req.body.client?.company || '', stage: 'replied', fields: JSON.stringify(req.body.fields || {}), step: Number(req.body.step) || 0, scenario: sc.key };
  const t0 = Date.now();
  const brain = require('./brain');
  const out = req.body.opener ? await brain.opener({ contact, slots: freeSlots(6), scenario: sc }) : await brain.think({ contact, slots: freeSlots(6), scenario: sc, turns });
  res.json({ ...out, ms: Date.now() - t0 });
}));
app.post('/api/scenarios/:key/play-client', wrap(async (req, res) => {
  const turns = (req.body.turns || []).map(t => ({ role: t.role === 'client' ? 'user' : 'assistant', content: String(t.text || '') })).filter(t => t.content);
  res.json({ text: await require('./brain').playClient({ persona: req.body.persona, turns }) });
}));
app.post('/api/scenarios', wrap((req, res) => res.json(scenarios.create(req.body || {}))));
app.delete('/api/scenarios/:key', wrap((req, res) => { scenarios.remove(req.params.key); res.json({ ok: true }); }));
app.post('/api/scenarios/:key/restore', wrap((req, res) => res.json(scenarios.restore(req.params.key, Number(req.body.history_id)))));
app.post('/api/scenarios/:key/preview', wrap((req, res) => {
  const sc = req.body.version === 'draft' ? scenarios.getDraft(req.params.key) : scenarios.get(req.params.key);
  const c = { name: req.body.name || 'Айдар Сериков', company: req.body.company || 'Лексус Алматы' };
  const t = scenarios.activeTemplates(sc)[0];
  if (req.body.first_message == null) return res.json({ first: t ? scenarios.render(t.text, c) : '', attach: t?.attach || null, ai: !t });
  res.json({ first: scenarios.render(req.body.first_message ?? sc.first_message, c), followups: (req.body.followups || sc.followups).map(f => ({ day: f.day, text: scenarios.render(f.text, c) })) });
}));

// ---------- материалы сценариев (и общие: ключ _common) ----------
app.get('/api/scenarios/:key/files', wrap((req, res) => {
  const rows = scenarios.files(req.params.key);
  const legacy = req.params.key === scenarios.COMMON ? require('./media').mediaFiles().map(f => ({ id: null, file: f, title: f, note: 'из папки media на компьютере', kind: /\.(mp4|mov|m4v)$/i.test(f) ? 'video' : /\.(jpe?g|png|webp|gif)$/i.test(f) ? 'image' : 'document', legacy: true })) : [];
  res.json([...rows, ...legacy]);
}));
app.post('/api/scenarios/:key/files', wrap((req, res) => res.json(scenarios.addFile(req.params.key, req.body))));
app.patch('/api/scenario-files/:id', wrap((req, res) => { scenarios.updateFile(Number(req.params.id), req.body); res.json({ ok: true }); }));
app.delete('/api/scenario-files/:id', wrap((req, res) => { scenarios.removeFile(Number(req.params.id)); res.json({ ok: true }); }));
app.get('/api/media-file', wrap((req, res) => res.sendFile(require('./media').mediaPath(String(req.query.f || '')))));

// ---------- база знаний ----------
app.get('/api/docs', wrap((req, res) => res.json(kb.list())));
app.get('/api/docs/:id', wrap((req, res) => res.json(kb.get(req.params.id) || {})));
app.post('/api/docs', wrap((req, res) => res.json(kb.upsert(null, req.body))));
app.put('/api/docs/:id', wrap((req, res) => res.json(kb.upsert(Number(req.params.id), req.body))));
app.delete('/api/docs/:id', wrap((req, res) => { kb.remove(req.params.id); res.json({ ok: true }); }));
app.post('/api/docs/upload', wrap((req, res) => {
  const name = String(req.body.file_name || 'файл');
  const content = req.body.text != null ? String(req.body.text) : kb.extractText(name, req.body.data);
  if (!content.trim()) throw new Error('В файле не нашлось текста');
  res.json(kb.upsert(req.body.id ? Number(req.body.id) : null, { title: req.body.title || name.replace(/\.[^.]+$/, ''), kind: req.body.kind, mode: req.body.mode || 'search', scenario: req.body.scenario, content, file_name: name }));
}));
// Проверка: что бот найдёт в базе на такой вопрос
app.post('/api/docs/test', wrap((req, res) => { const r = kb.forPrompt(req.body.scenario || 'sales', String(req.body.q || '')); res.json({ used: r.used, found: r.found }); }));

// ---------- вмешательство в диалог ----------
app.post('/api/contacts/:id/hint', wrap(async (req, res) => res.json(await engine.setHint(Number(req.params.id), req.body.text, !!req.body.reply_now))));
app.post('/api/contacts/:id/reply-now', wrap(async (req, res) => {
  touchContact(req.params.id, { bot_paused: 0, needs_human: 0 });
  await engine.replyTo(Number(req.params.id), { force: true }); res.json({ ok: true });
}));

// ---------- поиск клиентов (ниша → ЛПР → бот) ----------
const leads = require('./leads');
app.get('/api/leads/meta', wrap((req, res) => res.json({ niches: leads.niches(), cities: leads.cities(), settings: leads.settings(), searches: leads.searches(5) })));
app.get('/api/leads/settings', wrap((req, res) => res.json(leads.settings())));
app.put('/api/leads/settings', wrap((req, res) => { const r = leads.saveSettings(req.body || {}); logEvent(null, 'leads_settings', { autopilot: r.autopilot }); res.json(r); }));
app.post('/api/leads/search', wrap((req, res) => res.json(leads.startSearch(req.body || {}))));
app.get('/api/leads/search/:id', wrap((req, res) => res.json(leads.search(req.params.id) || {})));
app.get('/api/leads', wrap((req, res) => res.json({ rows: leads.list(req.query), summary: leads.summary(req.query.niche) })));
app.get('/api/leads/export.csv', wrap((req, res) => {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="leads.csv"' });
  res.send(leads.exportCsv(req.query.niche));
}));
app.post('/api/leads/to-bot/preview', wrap((req, res) => res.json(leads.preview(req.body || {}))));
app.post('/api/leads/to-bot', wrap((req, res) => res.json(leads.sendToBot(req.body || {}))));
app.get('/api/leads/void/queue', wrap((req, res) => res.json(leads.voidQueues({ niche: req.query.niche }))));
app.post('/api/leads/:id/void', wrap(async (req, res) => { const b = req.body || {}; res.json(await leads.attachVoidReport(+req.params.id, { name: b.name, url: b.url, text: b.text })); }));
app.get('/api/leads/:id/void', wrap((req, res) => res.json(leads.voidForLead(+req.params.id))));
app.get('/api/leads/:id', wrap((req, res) => { const l = leads.get(req.params.id); if (!l) throw new Error('Компания не найдена'); res.json(l); }));
app.post('/api/leads/:id/follow-dm', wrap((req, res) => res.json(leads.followDm(req.params.id))));
app.delete('/api/leads/:id', wrap((req, res) => { leads.remove(req.params.id); res.json({ ok: true }); }));

// ---------- Telegram Mini App: синхронизация ----------
app.get('/api/tgapp', wrap((req, res) => res.json({ url: (getSetting('tgapp') || {}).url || '', last_sync: getSetting('tgapp_last_sync') || null, token: !!config.telegram.token })));
app.put('/api/tgapp', wrap((req, res) => {
  const url = String((req.body || {}).url || '').trim().replace(/\/+$/, '');
  if (url && !/^https:\/\/[a-z0-9.-]+$/i.test(url)) throw new Error('Адрес должен начинаться с https://');
  setSetting('tgapp', { url }); res.json({ url, last_sync: getSetting('tgapp_last_sync') || null, token: !!config.telegram.token });
}));
app.post('/api/tgapp/sync', wrap(async (req, res) => res.json(await require('../scripts/tg-sync').syncAll())));


// ---------- песочница ----------
app.post('/api/sandbox/inbound', wrap(async (req, res) => {
  if (!config.sandbox()) throw new Error('Песочница выключена: WhatsApp подключён');
  const phone = normalizePhone(req.body.phone || '77000000001');
  const c = await engine.recordInbound({ from: phone, id: 'sbx.' + crypto.randomUUID(), text: String(req.body.text || ''), profileName: req.body.name });
  res.json({ contact_id: c?.id });
}));

// ---------- Telegram Mini App (контакты ЛПР) ----------
app.use(require('./tgapp/server').app);

// ---------- статика ----------
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: '1h' }));
app.get('/health', (req, res) => res.json({ ok: true }));

// ---------- рабочий цикл ----------
// Три независимых цикла: долгий ответ Claude не задерживает ни отправку пузырей, ни рассылку
const guard = fn => { let on = false; return async () => { if (on) return; on = true; try { await fn(); } catch (e) { logEvent(null, 'tick_error', { message: e.message }); } finally { on = false; } }; };
const replyLoop = guard(async () => {
  if (!getSetting('bot_enabled')) return;
  const due = db.prepare('SELECT id FROM contacts WHERE reply_due_at IS NOT NULL AND reply_due_at <= ? ORDER BY reply_due_at LIMIT 8').all(iso(new Date()));
  await Promise.all(due.map(r => engine.replyTo(r.id)));
});
const outboxLoop = guard(() => engine.flushOutbox());
const campaignLoop = guard(async () => { await engine.campaignTick(); await engine.meetingReminders(); });
// автопилот: бот узнал мобильный ЛПР у сотрудника компании → завести его в ту же рассылку
const dmLoop = guard(async () => { require('./leads').autoFollowDm(); });
// GREEN-API: сами забираем уведомления, публичный адрес не нужен
let greenRunning = true;
async function greenStep(green, seconds) {
  const n = await green.receive(seconds);
  if (!n || !n.receiptId) return false;
  try {
    const parsed = green.parse(n.body);
    if (parsed.state) await onWaState(parsed.state);
    await handleParsed(parsed);
  } catch (e) { logEvent(null, 'webhook_error', { message: e.message }); }
  await green.remove(n.receiptId); // удаляем в любом случае, иначе очередь встанет на одном уведомлении
  return true;
}
async function onWaState(state) {
  if (state === waState.value) return;
  waState.value = state;
  logEvent(null, 'wa_state', { state });
  const text = { notAuthorized: 'WhatsApp отключился от GREEN-API: отсканируйте QR-код в кабинете GREEN-API заново', blocked: 'WhatsApp заблокировал номер', yellowCard: 'WhatsApp приостановил отправку с номера из-за жалоб на спам' }[state];
  if (text) { console.log('ВНИМАНИЕ: ' + text); await require('./notify').alert(text); }
}
async function greenLoop() {
  const green = require('./greenapi');
  try {
    await onWaState(await green.getState());
    console.log('GREEN-API: состояние номера — ' + waState.value + (waState.value === 'authorized' ? '' : '. Откройте кабинет GREEN-API и отсканируйте QR-код'));
    if (await green.ensureSettings()) console.log('GREEN-API: настройки уведомлений обновлены, инстанс перезапускается (до 5 минут)');
  } catch (e) { console.log('GREEN-API: ' + e.message); }
  while (greenRunning) {
    try { await greenStep(green, 20); }
    catch (e) { logEvent(null, 'webhook_error', { message: e.message }); await new Promise(r => setTimeout(r, 5000)); }
  }
}

async function tick() { await replyLoop(); await outboxLoop(); await campaignLoop(); await dmLoop(); }

if (require.main === module) {
  if (!config.sandbox() && !config.adminPassword) {
    console.error('ОШИБКА: WhatsApp подключён, но ADMIN_PASSWORD не задан. Панель с перепиской клиентов нельзя оставлять без пароля. Задайте ADMIN_PASSWORD в .env');
    process.exit(1);
  }
  if (!config.sandbox() && config.wa.provider === 'meta' && !config.wa.appSecret) console.log('ВНИМАНИЕ: WA_APP_SECRET не задан — подпись вебхука не проверяется. Задайте его перед боевым запуском');
  process.on('unhandledRejection', e => logEvent(null, 'tick_error', { message: String(e?.message || e) }));
  const server = app.listen(config.port, () => {
    console.log(`Elevision Sales System: http://localhost:${config.port}`);
    console.log(config.sandbox() ? 'Режим: ПЕСОЧНИЦА (WhatsApp не подключён)' : `WhatsApp подключён (${config.isGreen() ? 'GREEN-API' : config.isWazzup() ? 'Wazzup' : config.is360() ? '360dialog' : 'Meta Cloud API'})`);
    console.log(config.mockBrain() ? 'Мозг: ДЕМО-правила (нет ключа OpenAI или Claude)' : 'Мозг: ' + config.brainName());
    if (!config.adminPassword) console.log('ВНИМАНИЕ: ADMIN_PASSWORD не задан — панель открыта без пароля');
  });
  if (!config.sandbox() && config.isGreen()) greenLoop();
  require('./tgapp/bot').start();
  setInterval(replyLoop, 500); setInterval(outboxLoop, 300); setInterval(campaignLoop, 5000); setInterval(dmLoop, 30000); setInterval(guard(async () => { const u = (getSetting('tgapp') || {}).url; if (u && config.telegram.token) await require('../scripts/tg-sync').syncAll(); }), 180000);
  const stop = () => (greenRunning = false, setTimeout(() => process.exit(0), 1500).unref(), server.close(() => { db.close(); process.exit(0); }));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

module.exports = { app, tick, greenStep };
