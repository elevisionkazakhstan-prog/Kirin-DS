'use strict';
// Веб-сервер Telegram Mini App: вход по подписи Telegram, сессии, поиск, выгрузка, рассылка, доступы.
const express = require('express');
const path = require('path');
const fs = require('fs');
const auth = require('./auth');
const store = require('./store');
const runs = require('./runs');
const mailer = require('./mailer');
const creds = require('./creds');
const media = require('./media');
const bot = require('./bot');
const exporters = require('./export');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '8mb' }));

function botToken() { return process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || ''; }

// Пользователь из подписи Telegram (заголовок X-Telegram-Init-Data)
function tgUser(req) {
  const init = req.header('x-telegram-init-data') || req.query.initData || '';
  const v = auth.validate(init, botToken());
  if (!v.ok) return { error: v.error };
  const u = store.user(v.user.id, { username: v.user.username, first_name: v.user.first_name, last_name: v.user.last_name });
  return { user: u, tg: v.user, startParam: v.startParam };
}
app.use((req, res, next) => {
  if (req.path === '/api/diag') return next();
  const r = tgUser(req);
  if (r.error) { if (req.path.startsWith('/api/')) return res.status(401).json({ error: r.error }); return next(); }
  req.tgUser = r.user; req.tg = r.tg; req.startParam = r.startParam;
  next();
});

const needUser = role => (req, res, next) => {
  if (!req.tgUser) return res.status(401).json({ error: 'Нужно открыть приложение из Telegram' });
  if (req.tgUser.status !== 'active' && role !== 'any') {
    if (req.path === '/api/join' || req.path === '/api/me') return next();
    return res.status(403).json({ error: 'Доступ ещё не открыт', code: 'pending' });
  }
  if (role === 'owner' && req.tgUser.role !== 'owner') return res.status(403).json({ error: 'Только для руководителя' });
  next();
};

// ---------- Я
app.get('/api/me', needUser('any'), (req, res) => {
  const u = req.tgUser;
  let access = u.status; let note = '';
  if (req.startParam && /^inv_/.test(req.startParam) && u.status === 'pending') {
    if (store.useInvite(req.startParam.replace(/^inv_/, ''), u.user_id)) { store.setStatus(u.user_id, 'active'); access = 'active'; note = 'Код принят — доступ открыт'; }
  }
  const fresh = store.getUser(u.user_id);
  res.json({
    user: { id: fresh.user_id, name: [fresh.first_name, fresh.last_name].filter(Boolean).join(' '), username: fresh.username, role: fresh.role, status: fresh.status },
    access, note, owner: fresh.role === 'owner', appUrl: process.env.WEBAPP_URL || '',
    features: { voice: media.configured(), green: mailer.green().ready, gemini: !!creds.get('gemini_key'), deepseek: !!creds.get('deepseek_key'), llm: require('./llm').available() },
  });
});
app.post('/api/join', needUser('any'), (req, res) => {
  const code = String(req.body.code || '').trim().replace(/^inv_/, '');
  if (!code) return res.status(400).json({ error: 'Введите код приглашения' });
  if (!store.useInvite(code, req.tgUser.user_id)) return res.status(400).json({ error: 'Код не найден или уже использован' });
  store.setStatus(req.tgUser.user_id, 'active');
  res.json({ ok: true });
});

// ---------- Сессии (память)
app.get('/api/sessions', needUser(), (req, res) => {
  res.json({ sessions: store.sessions(req.tgUser.user_id) });
});
app.post('/api/sessions', needUser(), (req, res) => {
  const s = store.session(req.tgUser.user_id);
  res.json({ session: s });
});
app.patch('/api/sessions/:id', needUser(), (req, res) => {
  const row = require('../db').db.prepare('SELECT * FROM tg_sessions WHERE id = ? AND user_id = ?').get(req.params.id, req.tgUser.user_id);
  if (!row) return res.status(404).json({ error: 'Сессия не найдена' });
  if (req.body.title) store.patchSession(row.id, { title: String(req.body.title).trim().slice(0, 80) || row.title });
  res.json({ ok: true });
});
app.delete('/api/sessions/:id', needUser(), (req, res) => {
  const { db } = require('../db');
  const row = db.prepare('SELECT * FROM tg_sessions WHERE id = ? AND user_id = ?').get(req.params.id, req.tgUser.user_id);
  if (!row) return res.status(404).json({ error: 'Сессия не найдена' });
  db.prepare('DELETE FROM tg_messages WHERE session_id = ?').run(row.id);
  db.prepare('DELETE FROM tg_searches WHERE session_id = ?').run(row.id);
  db.prepare('DELETE FROM tg_sessions WHERE id = ?').run(row.id);
  res.json({ ok: true });
});
app.get('/api/sessions/:id', needUser(), (req, res) => {
  const { db } = require('../db');
  const row = db.prepare('SELECT * FROM tg_sessions WHERE id = ? AND user_id = ?').get(req.params.id, req.tgUser.user_id);
  if (!row) return res.status(404).json({ error: 'Сессия не найдена' });
  const msgs = store.messages(row.id);
  // последние поиски сессии
  const searches = db.prepare('SELECT id, kind, query, status, progress, error, result, created_at FROM tg_searches WHERE session_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20').all(row.id, req.tgUser.user_id)
    .map(s => ({ id: s.id, kind: s.kind, query: s.query, status: s.status, progress: s.progress ? JSON.parse(s.progress) : {}, error: s.error, created_at: s.created_at, result: s.result ? JSON.parse(s.result) : null }));
  res.json({ session: row, messages: msgs, searches, features: { voice: media.configured(), gemini: !!creds.get('gemini_key'), green: mailer.green().ready } });
});

// ---------- Поиск
app.post('/api/messages', needUser(), async (req, res) => {
  const text = String(req.body.text || '').trim();
  const sessionId = req.body.session_id || null;
  if (!text) return res.status(400).json({ error: 'Пустое сообщение' });
  const intent = await runs.parseIntent(text);
  // если в сессии ещё нет сообщений — это «Новый поиск», даём ей название
  const before = sessionId ? require('../db').db.prepare('SELECT * FROM tg_sessions WHERE id = ?').get(sessionId) : null;
  const out = runs.create(req.tgUser.user_id, sessionId, text, intent);
  if (['site', 'company', 'person', 'niche', 'void'].includes(intent.kind)) {
    require('../db').db.prepare("UPDATE tg_sessions SET title = ? WHERE id = ? AND title = 'Новый поиск'").run(text.slice(0, 60), out.sessionId);
  }
  if (out.searchId) {
    setImmediate(() => runs.runSearch(out.searchId, intent).catch(() => {}));
  }
  res.json(out);
});
app.get('/api/llm/models', needUser(), async (req, res) => {
  try {
    const key = require('./llm').key();
    const gk = require('./creds').get('gemini_key');
    if (!gk) return res.json({ models: [] });
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { headers: { 'x-goog-api-key': gk }, signal: AbortSignal.timeout(20000) });
    const d = await r.json();
    res.json({ models: (d.models || []).map(m => m.name.replace('models/', '')).filter(n => /flash|pro|lite/.test(n)) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/llm/parse', needUser(), async (req, res) => {
  const text = String(req.body.text || '');
  const intentLib = require('./intent');
  let rule = null; try { rule = intentLib.parse(text); } catch (e) { rule = { error: e.message }; }
  let smart = null, err = null;
  try { smart = await require('./llm').parseIntent(text, rule); } catch (e) { err = e.message; }
  res.json({ rule, smart, err, raw: (require('./llm').lastRaw() || '').slice(0, 1200) });
});
app.post('/api/llm/test', needUser(), async (req, res) => {
  try {
    const llm = require('./llm');
    if (!llm.available()) return res.status(400).json({ error: 'Ключ LLM не задан' });
    const text = await llm.chat([{ role: 'user', content: 'Ответь одним словом: работает' }], { maxTokens: 200, timeout: 40000 });
    res.json({ ok: true, text });
  } catch (e) { res.status(500).json({ error: e.message || String(e) }); }
});
app.get('/api/search/:id', needUser(), (req, res) => {
  const s = store.getSearch(req.params.id);
  if (!s || s.user_id !== req.tgUser.user_id) return res.status(404).json({ error: 'Поиск не найден' });
  res.json({ search: { id: s.id, kind: s.kind, query: s.query, status: s.status, progress: s.progress, error: s.error, result: s.result, created_at: s.created_at, session_id: s.session_id } });
});
app.post('/api/search/:id/retry', needUser(), (req, res) => {
  const { db } = require('../db');
  const s = store.getSearch(req.params.id);
  if (!s || s.user_id !== req.tgUser.user_id) return res.status(404).json({ error: 'Поиск не найден' });
  if (s.status === 'running') return res.json({ ok: true });
  db.prepare("UPDATE tg_searches SET status='running', error=NULL, progress=? WHERE id=?").run(JSON.stringify({ stage: 'Повторяю поиск' }), s.id);
  setImmediate(() => runs.runSearch(s.id).catch(() => {}));
  res.json({ ok: true });
});

// ---------- Распознавание (голос/фото)
app.post('/api/recognize', needUser(), async (req, res) => {
  try {
    if (!media.configured()) return res.status(400).json({ error: 'Не задан ключ Gemini. Откройте Настройки → Распознавание.' });
    const { kind, mime, data } = req.body || {};
    const buf = Buffer.from(String(data || '').replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length) return res.status(400).json({ error: 'Пустой файл' });
    const text = kind === 'voice' ? await media.transcribe(buf, mime || 'audio/ogg') : await media.fromImage(buf, mime || 'image/jpeg');
    res.json({ text: String(text || '').trim() });
  } catch (e) { res.status(500).json({ error: e.message || String(e) }); }
});

// ---------- Выгрузка
app.get('/api/search/:id/export', needUser(), (req, res) => {
  const s = store.getSearch(req.params.id);
  if (!s || s.user_id !== req.tgUser.user_id) return res.status(404).json({ error: 'Поиск не найден' });
  const contacts = (s.result && s.result.contacts) || [];
  const fmt = String(req.query.format || 'xlsx').toLowerCase();
  const ids = req.query.ids ? String(req.query.ids).split(',').map(Number).filter(Number.isFinite) : [];
  const title = 'Контакты: ' + String(s.query).slice(0, 60);
  const base = 'contacts-' + String(s.query).toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40);
  const disp = ext => `attachment; filename="contacts.${ext}"; filename*=UTF-8''${encodeURIComponent(base)}.${ext}`;
  if (fmt === 'txt') { res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Content-Disposition', disp('txt')); return res.send(exporters.txt(contacts, ids, title)); }
  if (fmt === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', disp('csv')); return res.send(exporters.csv(contacts, ids)); }
  const buf = exporters.xlsx(contacts, ids, title);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', disp('xlsx'));
  res.send(buf);
});

// ---------- Рассылка через GREEN-API
app.post('/api/search/:id/mail', needUser(), async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
    const out = await mailer.run({ userId: req.tgUser.user_id, searchId: req.params.id, text: req.body.text, ids, dryRun: !!req.body.dryRun });
    res.json(out);
  } catch (e) { res.status(400).json({ error: e.message || String(e) }); }
});
app.get('/api/mailings', needUser(), (req, res) => {
  res.json({ mailings: store.mailings(req.tgUser.user_id).map(m => ({ ...m, log: m.log ? JSON.parse(m.log) : [] })) });
});

// ---------- Настройки
app.get('/api/settings', needUser(), (req, res) => {
  res.json({ settings: creds.all(), features: { voice: media.configured(), green: mailer.green().ready }, appUrl: process.env.WEBAPP_URL || '' });
});
app.post('/api/settings', needUser('owner'), (req, res) => {
  const b = req.body || {};
  if (b.gemini_key != null) creds.set('gemini_key', String(b.gemini_key).trim());
  if (b.deepseek_key != null) creds.set('deepseek_key', String(b.deepseek_key).trim());
  if (b.green_id != null) creds.set('green_id', String(b.green_id).trim());
  if (b.green_token != null) creds.set('green_token', String(b.green_token).trim());
  res.json({ settings: creds.all(), features: { voice: media.configured(), green: mailer.green().ready } });
});

// ---------- Люди и доступы (руководитель)
app.get('/api/users', needUser('owner'), (req, res) => {
  res.json({ users: store.listUsers().map(u => ({ id: u.user_id, name: [u.first_name, u.last_name].filter(Boolean).join(' '), username: u.username, role: u.role, status: u.status, created_at: u.created_at, last_seen: u.last_seen })), invites: store.invites() });
});
app.post('/api/users/:id/status', needUser('owner'), (req, res) => {
  const st = String(req.body.status || '');
  if (!['active', 'pending', 'blocked'].includes(st)) return res.status(400).json({ error: 'Статус: active, pending, blocked' });
  if (Number(req.params.id) === req.tgUser.user_id && st !== 'active') return res.status(400).json({ error: 'Нельзя закрыть доступ самому себе' });
  store.setStatus(Number(req.params.id), st);
  res.json({ ok: true });
});
app.post('/api/invites', needUser('owner'), (req, res) => {
  const code = store.invite(req.tgUser.user_id, String(req.body.note || '').slice(0, 80));
  const botUser = process.env.BOT_USERNAME || '';
  const link = botUser ? `https://t.me/${botUser}?start=inv_${code}` : '';
  res.json({ code, link, note: req.body.note || '' });
});


// Диагностика сети с сервера (какие поисковики доступны из Render)
app.get('/api/diag', async (req, res) => {
  if (req.query.k !== (process.env.DIAG_KEY || 'elvision-diag-2026')) return res.status(403).json({ error: 'key' });
  const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const targets = {
    google: 'https://www.google.com/search?q=BI+Group+linkedin',
    bing_rss: 'https://www.bing.com/search?q=BI+Group+linkedin&format=rss',
    ddg_html: 'https://html.duckduckgo.com/html/?q=BI+Group+linkedin',
    ddg_lite: 'https://lite.duckduckgo.com/lite/?q=BI+Group+linkedin',
    brave: 'https://search.brave.com/search?q=BI+Group+linkedin',
    mojeek: 'https://www.mojeek.com/search?q=BI+Group+linkedin',
    yandex: 'https://yandex.kz/search/?text=BI+Group+linkedin',
    searx: 'https://searx.be/search?q=BI+Group+linkedin&format=json',
    searx_html: 'https://searx.be/search?q=BI+Group+linkedin',
    yahoo: 'https://search.yahoo.com/search?p=BI+Group+linkedin',
    startpage: 'https://www.startpage.com/sp/search?query=BI+Group+linkedin',
    linkedin: 'https://www.linkedin.com/in/',
    instagram_api: 'https://www.instagram.com/api/v1/users/web_profile_info/?username=instagram',
    instagram_www: 'https://www.instagram.com/instagram/',
    site_bigroup: 'https://bi.group/',
    hh: 'https://hh.kz/',
    archive: 'https://web.archive.org/',
    jina_ddg: 'https://r.jina.ai/https://html.duckduckgo.com/html/?q=BI+Group+%D0%BC%D0%B0%D1%80%D0%BA%D0%B5%D1%82%D0%B8%D0%BD%D0%B3+linkedin.com%2Fin',
    jina_bing: 'https://r.jina.ai/https://www.bing.com/search?q=BI+Group+%D0%BC%D0%B0%D1%80%D0%BA%D0%B5%D1%82%D0%B8%D0%BD%D0%B3+linkedin.com%2Fin',
    jina_site: 'https://r.jina.ai/https://bi.group/',
  };
  const out = {};
  if (req.query.users) {
    const store = require('./store');
    out.users = store.listUsers().slice(0, 30).map(u => ({ id: u.user_id, username: u.username, name: [u.first_name, u.last_name].filter(Boolean).join(' '), role: u.role, status: u.status, created: u.created_at, seen: u.last_seen }));
    out.invites = store.invites().slice(0, 10).map(i => ({ code: i.code, used_by: i.used_by, used_at: i.used_at, created: i.created_at }));
    return res.json(out);
  }
  await Promise.all(Object.entries(targets).map(async ([k, u]) => {
    const t0 = Date.now();
    try {
      const r = await fetch(u, { headers: { 'User-Agent': UA, 'x-ig-app-id': '936619743392459', Accept: '*/*' }, signal: AbortSignal.timeout(15000), redirect: 'follow' });
      const text = await r.text();
      out[k] = { status: r.status, len: text.length, ms: Date.now() - t0, li: (text.match(/linkedin\.com\/in\//g) || []).length, title: ((text.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').slice(0, 60) };
    } catch (e) { out[k] = { error: e.message.slice(0, 80), ms: Date.now() - t0 }; }
  }));
  res.json(out);
});

// ---------- Статика Mini App
const pub = path.join(__dirname, 'public');
app.use('/tgapp', express.static(pub, { maxAge: '1h' }));
app.get(['/tgapp', '/tgapp/'], (req, res) => res.sendFile(path.join(pub, 'index.html')));
if (fs.existsSync(path.join(pub, 'index.html'))) {
  app.get('/', (req, res) => res.sendFile(path.join(pub, 'index.html')));
}

module.exports = { app };
