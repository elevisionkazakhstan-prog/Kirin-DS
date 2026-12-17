'use strict';
// Поиск клиентов внутри системы: ниша → компании → ЛПР по рекламе → оценка → передача боту.
// Конвейер: поиск на картах → объединение → сайт → госреестр → сигналы → люди → бюджет → A/B/C.
// Отправка сообщений начинается только по кнопке в панели или если включён автопилот.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, getSetting, setSetting, logEvent, emitChange } = require('../db');
const { normalizePhone, iso } = require('../util');
const importer = require('../importer');
const core = require('./core');
const net = require('./net');
const lpr = require('./lpr');

const ROOT = path.join(__dirname, '..', '..');
const NICHES = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'niches.json'), 'utf8'));
const CONF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'leads.json'), 'utf8'));
const DEMO_FILE = path.join(ROOT, 'data-demo', 'developers_almaty.json');

db.exec(`
CREATE TABLE IF NOT EXISTS lead_searches (
  id INTEGER PRIMARY KEY, niche TEXT NOT NULL, city TEXT, limit_n INTEGER, source TEXT,
  status TEXT DEFAULT 'running', step TEXT, done_n INTEGER DEFAULT 0, total_n INTEGER DEFAULT 0, found_n INTEGER DEFAULT 0,
  log TEXT DEFAULT '', error TEXT, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), finished_at TEXT
);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, niche TEXT, city TEXT, name TEXT NOT NULL, website TEXT,
  grade TEXT, score INTEGER DEFAULT 0, excluded TEXT, budget_level TEXT, budget_high REAL,
  main_name TEXT, main_role TEXT, bot_phone TEXT, bot_kind TEXT,
  data TEXT NOT NULL, card TEXT NOT NULL, search_id INTEGER,
  contact_id INTEGER, dm_contact_id INTEGER, sent_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_leads_niche ON leads(niche, grade);
`);

// ---------- настройки поиска ----------
const DEFAULT_SETTINGS = {
  twogis_key: '', google_key: '', serpapi_key: '', brave_key: '', cse_key: '', cse_cx: '', autopilot: false, follow_dm: true, scenario: 'sales', daily_limit: 25, min_grade: 'B',
  exclude_clients: CONF.exclude.clients, exclude_partners: CONF.exclude.partners,
};
function settings() { return { ...DEFAULT_SETTINGS, ...(getSetting('leads') || {}) }; }
function keys() {
  const s = settings();
  return { twogis: (process.env.TWOGIS_API_KEY || s.twogis_key || '').trim(), google: (process.env.GOOGLE_PLACES_API_KEY || s.google_key || '').trim(),
    serpapi: (process.env.SERPAPI_KEY || s.serpapi_key || '').trim(), brave: (process.env.BRAVE_API_KEY || s.brave_key || '').trim(),
    cseKey: (process.env.GOOGLE_CSE_KEY || s.cse_key || '').trim(), cseCx: (process.env.GOOGLE_CSE_CX || s.cse_cx || '').trim() };
}
const tail = k => k ? '••••' + k.slice(-4) : '';
function publicSettings() {
  const s = settings(), k = keys();
  return { ...s, twogis_key: undefined, google_key: undefined, serpapi_key: undefined, brave_key: undefined, cse_key: undefined,
    has_twogis: !!k.twogis, has_google: !!k.google, has_serpapi: !!k.serpapi, has_brave: !!k.brave, has_cse: !!(k.cseKey && k.cseCx),
    twogis_tail: tail(k.twogis), google_tail: tail(k.google), serpapi_tail: tail(k.serpapi), brave_tail: tail(k.brave), cse_tail: tail(k.cseKey),
    twogis_env: !!process.env.TWOGIS_API_KEY, google_env: !!process.env.GOOGLE_PLACES_API_KEY, serpapi_env: !!process.env.SERPAPI_KEY,
    brave_env: !!process.env.BRAVE_API_KEY, cse_env: !!process.env.GOOGLE_CSE_KEY };
}
function saveSettings(patch) {
  const s = settings();
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (patch[k] !== undefined) s[k] = patch[k];
  if (patch.clear_twogis) s.twogis_key = ''; if (patch.clear_google) s.google_key = '';
  if (patch.clear_serpapi) s.serpapi_key = ''; if (patch.clear_brave) s.brave_key = ''; if (patch.clear_cse) { s.cse_key = ''; s.cse_cx = ''; }
  for (const k of ['exclude_clients', 'exclude_partners']) if (typeof s[k] === 'string') s[k] = s[k].split(/[\n,]/).map(x => x.trim()).filter(Boolean);
  s.daily_limit = Math.max(1, Math.min(500, Number(s.daily_limit) || 25));
  if (!['A', 'B', 'C'].includes(s.min_grade)) s.min_grade = 'B';
  setSetting('leads', s);
  return publicSettings();
}

function niches() {
  return Object.entries(NICHES).map(([key, n]) => ({ key, title: n.title, segment: n.segment, priority: n.priority, lpr_roles: n.lpr_roles, unit_name: n.unit_name, market_note: n.market_note }));
}
function cities() { return Object.keys(CONF.cities); }

// ---------- конвейер ----------
function leadKey(c) {
  if (c.website) { const h = c.website.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, ''); if (h) return h; }
  return c.name.toLowerCase().replace(/[^a-zа-яёәғқңөұүһі0-9]/g, '');
}
function merge(list) {
  const out = new Map();
  for (const c of list) {
    if (!c.name) continue;
    const k = leadKey(c);
    if (!out.has(k)) { out.set(k, c); continue; }
    const m = out.get(k);
    c.phones.forEach(p => core.addPhone(m, p)); c.sources.forEach(s => core.addSource(m, s));
    m.website = m.website || c.website; m.units = Math.max(m.units, c.units);
    m.emails.push(...c.emails.filter(e => !m.emails.includes(e))); m.signals.push(...c.signals); Object.assign(m.provider_ids, c.provider_ids);
    if (!m.people.length) m.people = c.people;
  }
  return [...out.values()];
}
function markExcluded(c, s) {
  const name = c.name.toLowerCase();
  if (s.exclude_clients.some(w => name.includes(w.toLowerCase()))) c.excluded = 'клиент';
  else if (s.exclude_partners.some(w => name.includes(w.toLowerCase()))) c.excluded = 'партнёр (наш ЖК)';
}
// Ручные находки из прошлых поисков (люди, контакты отделов) не теряем при повторном поиске
function keepResearch(c, old) {
  if (!old) return;
  for (const p of old.people || []) if (!c.people.some(x => x.name === p.name)) c.people.push(p);
  for (const d of old.dept_contacts || []) if (!c.dept_contacts.some(x => x.value === d.value)) c.dept_contacts.push(d);
  if (!c.bin && old.bin) c.bin = old.bin;
  if (!c.employees && old.employees) c.employees = old.employees;
  if (!c.director && old.director) c.director = old.director;
  c.units = Math.max(c.units || 0, old.units || 0);
}

async function runPipeline({ nicheKey, city, limit, items, offline, http, log = () => {}, step = () => {}, existing = () => null }) {
  const niche = NICHES[nicheKey]; if (!niche) throw new Error('Нет такой ниши');
  const s = settings(), k = keys();
  const ccfg = CONF.cities[city] || CONF.cities[CONF.defaults.city];
  const found = [];
  if (items) { found.push(...net.fromItems(items, city)); log(`Из списка: ${found.length} компаний`); }
  if (!offline && !items) {
    step('Ищу компании на картах');
    const provs = CONF.defaults.providers.filter(p => p === 'osm' || (p === '2gis' && k.twogis) || (p === 'google' && k.google));
    for (const prov of provs) {
      if (prov === 'osm') {
        if (found.length >= limit) continue;
        const got = await net.fromOsm(http, niche.osm_tags, city, ccfg, limit).catch(e => (log('OpenStreetMap: ' + e.message), []));
        log(`OpenStreetMap: ${got.length}`); found.push(...got); continue;
      }
      for (const q of niche.map_queries) {
        if (found.length >= limit * 2) break;
        const got = await (prov === '2gis' ? net.from2gis(http, k.twogis, q, city, ccfg, limit) : net.fromGoogle(http, k.google, q, city, ccfg, limit))
          .catch(e => (log(e.message), []));
        log(`${prov === '2gis' ? '2GIS' : 'Google Maps'}: «${q}» → ${got.length}`); found.push(...got);
      }
    }
  }
  const companies = merge(found).slice(0, limit);
  log(`Уникальных компаний: ${companies.length}`);
  let i = 0;
  for (const c of companies) {
    i++; step(`Изучаю ${c.name}`, i, companies.length);
    c.niche = nicheKey; markExcluded(c, s);
    keepResearch(c, existing(leadKey(c)));
    if (!offline) {
      try {
        await net.profileSite(http, c, CONF.defaults.site_pages);
        await net.enrichRegistry(http, c);
        await net.hhSignals(http, c, ccfg.hh_area);
        await lpr.research(http, c, { niche: nicheKey, area: ccfg.hh_area, timeout: 15000, linkedinKeys: keys() });
      } catch (e) { c.notes.push('ошибка источника: ' + e.message); }
    }
    core.markPremium(c, niche.premium_words);
    c.budget = core.estimateBudget(c, niche);
    core.score(c, niche, CONF.scoring);
    c.card = core.card(c, niche);
    c.bot = core.botTarget(c, c.card);
  }
  companies.sort((a, b) => (a.excluded ? 1 : 0) - (b.excluded ? 1 : 0) || b.score - a.score);
  return companies;
}

// ---------- хранение ----------
function existingData(key) { const r = db.prepare('SELECT data FROM leads WHERE key = ?').get(key); return r ? JSON.parse(r.data) : null; }
function saveCompanies(companies, searchId) {
  const up = db.prepare(`INSERT INTO leads(key, niche, city, name, website, grade, score, excluded, budget_level, budget_high, main_name, main_role, bot_phone, bot_kind, data, card, search_id)
    VALUES(@key,@niche,@city,@name,@website,@grade,@score,@excluded,@budget_level,@budget_high,@main_name,@main_role,@bot_phone,@bot_kind,@data,@card,@search_id)
    ON CONFLICT(key) DO UPDATE SET niche=excluded.niche, city=excluded.city, name=excluded.name, website=excluded.website, grade=excluded.grade, score=excluded.score,
      excluded=excluded.excluded, budget_level=excluded.budget_level, budget_high=excluded.budget_high, main_name=excluded.main_name, main_role=excluded.main_role,
      bot_phone=excluded.bot_phone, bot_kind=excluded.bot_kind, data=excluded.data, card=excluded.card, search_id=excluded.search_id, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  db.transaction(() => {
    for (const c of companies) {
      const { card, bot, ...data } = c;
      up.run({ key: leadKey(c), niche: c.niche, city: c.city, name: c.name, website: c.website || null, grade: c.grade, score: c.score, excluded: c.excluded || null,
        budget_level: c.budget.level, budget_high: c.budget.high_mln ?? null, main_name: card.main?.name || null, main_role: card.main?.role_label || null,
        bot_phone: bot?.phone || null, bot_kind: bot?.kind || null, data: JSON.stringify({ ...data, bot }), card: JSON.stringify(card), search_id: searchId });
    }
  })();
}

// ---------- поиск как задача с прогрессом ----------
let running = null;
const queue = [];
function startSearch({ niche, city, limit, list_text, demo }) {
  if (demo) niche = 'developers';
  if (!NICHES[niche]) throw new Error('Выберите нишу');
  city = CONF.cities[city] ? city : CONF.defaults.city;
  limit = Math.max(1, Math.min(200, Number(limit) || CONF.defaults.limit));
  let items = null, source = 'maps';
  if (demo) { items = JSON.parse(fs.readFileSync(DEMO_FILE, 'utf8')).companies; source = 'demo'; niche = 'developers'; city = 'Алматы'; }
  else if (list_text && String(list_text).trim()) { items = net.parseListText(list_text); source = 'list'; if (!items.length) throw new Error('В списке не нашёл ни одной компании'); }
  const r = db.prepare('INSERT INTO lead_searches(niche, city, limit_n, source, step) VALUES(?,?,?,?,?)').run(niche, city, limit, source, 'В очереди');
  const job = { id: Number(r.lastInsertRowid), niche, city, limit, items, offline: source === 'demo' };
  queue.push(job); pump();
  return { id: job.id };
}
async function pump() {
  if (running || !queue.length) return;
  running = queue.shift();
  const job = running, lines = [];
  const upd = patch => { const keys = Object.keys(patch); db.prepare(`UPDATE lead_searches SET ${keys.map(k => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...patch, id: job.id }); emitChange({ scope: 'leads' }); };
  const log = t => { lines.push(t); upd({ log: lines.slice(-60).join('\n') }); };
  try {
    const http = module.exports._http || new net.Http({ userAgent: CONF.defaults.user_agent, delayMs: CONF.defaults.request_delay_s * 1000, cacheDir: path.join(config.dataDir, 'cache') });
    if (!job.items && !job.offline) {
      const k = keys();
      log(k.twogis || k.google ? `Источники: ${[k.twogis && '2GIS', k.google && 'Google Maps', 'OpenStreetMap'].filter(Boolean).join(', ')}` : 'Ключей 2GIS и Google нет: ищу только в бесплатной OpenStreetMap, охват слабее');
    }
    const companies = await runPipeline({ nicheKey: job.niche, city: job.city, limit: job.limit, items: job.items, offline: job.offline, http, log, existing: existingData,
      step: (text, done, total) => upd({ step: text, ...(total ? { done_n: done, total_n: total } : {}) }) });
    saveCompanies(companies, job.id);
    const ok = companies.filter(c => !c.excluded && c.bot && gradeOk(c.grade, settings().min_grade)).length;
    upd({ status: 'done', step: 'Готово', found_n: companies.length, finished_at: iso(new Date()) });
    log(`Найдено компаний: ${companies.length}, из них боту можно передать: ${ok}`);
    logEvent(null, 'leads_found', { search_id: job.id, niche: job.niche, n: companies.length });
    if (settings().autopilot && ok) {
      const r = sendToBot({ search_id: job.id, start: true, auto: true });
      log(`Автопилот: ${r.added + r.updated} новых контактов отправлено боту в рассылку «${r.campaign_name}»`);
    }
  } catch (e) {
    upd({ status: 'error', step: 'Ошибка', error: e.message, finished_at: iso(new Date()) });
    logEvent(null, 'leads_error', { message: e.message });
  } finally { running = null; setImmediate(pump); }
}
function searches(limit = 10) { return db.prepare('SELECT * FROM lead_searches ORDER BY id DESC LIMIT ?').all(limit); }
function search(id) { return db.prepare('SELECT * FROM lead_searches WHERE id = ?').get(id); }

// ---------- список и карточка ----------
const gradeOk = (g, min) => ({ A: ['A'], B: ['A', 'B'], C: ['A', 'B', 'C'] }[min] || ['A', 'B']).includes(g);
const BOT_STAGE_SQL = `(SELECT stage FROM contacts WHERE id = l.contact_id)`;
function list({ niche, grade, q, bot } = {}) {
  const where = [], args = {};
  if (niche) { where.push('l.niche = @niche'); args.niche = niche; }
  if (grade) { where.push('l.grade = @grade'); args.grade = grade; }
  if (q) { where.push('(l.name LIKE @q OR l.main_name LIKE @q OR l.website LIKE @q)'); args.q = `%${q}%`; }
  if (bot === 'sent') where.push('l.contact_id IS NOT NULL');
  if (bot === 'ready') where.push('l.contact_id IS NULL AND l.bot_phone IS NOT NULL AND l.excluded IS NULL');
  const rows = db.prepare(`SELECT l.id, l.niche, l.city, l.name, l.website, l.grade, l.score, l.excluded, l.budget_level, l.budget_high, l.main_name, l.main_role, l.bot_phone, l.bot_kind,
      l.contact_id, l.dm_contact_id, l.sent_at, c.stage bot_stage, (SELECT stage FROM contacts WHERE id = l.dm_contact_id) dm_stage, c.last_inbound_at, c.needs_human, json_extract(c.fields, '$.contact_of_dm') contact_of_dm,
      (SELECT COUNT(*) FROM meetings m WHERE m.contact_id IN (l.contact_id, l.dm_contact_id) AND m.status IN ('planned','done')) meetings
    FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY (l.excluded IS NOT NULL), l.score DESC, l.name LIMIT 1000`).all(args);
  return rows;
}
function summary(niche) {
  const w = niche ? 'WHERE niche = ?' : '', a = niche ? [niche] : [];
  const n = (cond) => db.prepare(`SELECT COUNT(*) n FROM leads ${w ? w + ' AND ' : 'WHERE '}${cond}`).get(...a).n;
  return { total: n('1=1'), a: n(`grade = 'A' AND excluded IS NULL`), named: n('main_name IS NOT NULL'), ready: n(`contact_id IS NULL AND bot_phone IS NOT NULL AND excluded IS NULL AND grade IN (${gradeList(settings().min_grade)})`),
    sent: n('contact_id IS NOT NULL'), meetings: db.prepare(`SELECT COUNT(*) n FROM meetings m JOIN leads l ON m.contact_id IN (l.contact_id, l.dm_contact_id) ${w ? 'WHERE l.niche = ?' : ''}`).get(...a).n,
    niches: db.prepare('SELECT niche, COUNT(*) n FROM leads GROUP BY niche').all() };
}
const gradeList = min => ({ A: ['A'], B: ['A', 'B'], C: ['A', 'B', 'C'] }[min] || ['A', 'B']).map(g => `'${g}'`).join(',');
const PHONE_KIND = core.PHONE_KIND;
function get(id) {
  const l = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!l) return null;
  const data = JSON.parse(l.data), card = JSON.parse(l.card), niche = NICHES[l.niche] || {};
  const contact = l.contact_id ? db.prepare('SELECT id, phone, name, stage, summary, fields, last_inbound_at, last_outbound_at, needs_human, opted_out FROM contacts WHERE id = ?').get(l.contact_id) : null;
  const dm = l.dm_contact_id ? db.prepare('SELECT id, phone, name, stage FROM contacts WHERE id = ?').get(l.dm_contact_id) : null;
  const meetings = db.prepare(`SELECT starts_at, status FROM meetings WHERE contact_id IN (?, ?) ORDER BY starts_at DESC`).all(l.contact_id || -1, l.dm_contact_id || -1);
  const fields = contact ? JSON.parse(contact.fields || '{}') : {};
  return {
    id: l.id, name: l.name, niche: l.niche, niche_title: niche.title, city: l.city, website: data.website, address: data.address, grade: l.grade, score: l.score, excluded: l.excluded,
    contact_quality: data.contact_quality, budget: data.budget, units: data.units ? core.unitsText(data.units, niche.unit_name || 'филиал') : '', employees: data.employees,
    legal_name: data.legal_name, bin: data.bin, oked: data.oked, rating: data.rating, reviews: data.reviews, instagram: data.instagram, emails: data.emails,
    phones: data.phones.map(p => ({ number: core.pretty(p.number), raw: p.number, kind: PHONE_KIND[p.kind] || p.kind, mobile: p.kind === 'mobile', label: p.label, source: p.source })),
    dept_contacts: data.dept_contacts, signals: data.signals, sources: data.sources, notes: data.notes, card, bot_target: data.bot ? { ...data.bot, pretty: core.pretty('+' + normalizePhone(data.bot.phone)) } : null,
    bot: contact && { id: contact.id, stage: contact.stage, summary: contact.summary, needs_human: !!contact.needs_human, opted_out: !!contact.opted_out,
      last_inbound_at: contact.last_inbound_at, last_outbound_at: contact.last_outbound_at, contact_of_dm: fields.contact_of_dm || '', decision_maker: fields.decision_maker || '' },
    dm_contact: dm, meetings, sent_at: l.sent_at, lpr: data.lpr || null,
    people: (data.people || []).map(p => ({ name: p.name, position: p.position, role: p.role, phone: p.phone, email: p.email, email_guess: p.email_guess, telegram: p.telegram, contact_type: p.contact_type, source: p.source, confidence: p.confidence, current: p.current, status: p.status, found_via: p.found_via || '' })),
  };
}

// ---------- передача боту ----------
const clean = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
function pickForBot({ ids, search_id, niche }) {
  const min = settings().min_grade;
  let rows;
  if (ids?.length) rows = db.prepare(`SELECT * FROM leads WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids.map(Number));
  else if (search_id) rows = db.prepare(`SELECT * FROM leads WHERE search_id = ? AND grade IN (${gradeList(min)})`).all(search_id);
  else rows = db.prepare(`SELECT * FROM leads WHERE grade IN (${gradeList(min)}) ${niche ? 'AND niche = ?' : ''}`).all(...(niche ? [niche] : []));
  return rows.filter(l => !l.excluded && l.bot_phone && !l.contact_id);
}
function preview(opts) {
  const rows = pickForBot(opts);
  return { n: rows.length, lpr: rows.filter(l => l.bot_kind === 'lpr').length, company: rows.filter(l => l.bot_kind === 'company').length,
    names: rows.slice(0, 8).map(l => l.name), more: Math.max(0, rows.length - 8) };
}
function ensureCampaign({ listId, scenario, dailyLimit, name }) {
  const scenarios = require('../scenarios'), defaults = require('../knowledge');
  const sc = db.prepare('SELECT status FROM scenarios WHERE key = ?').get(scenario);
  if (!sc) throw new Error('Сценарий не найден');
  if (sc.status !== 'live') throw new Error('Сценарий ещё не одобрен: откройте «Сценарии», проверьте и нажмите «Одобрить»');
  if (scenarios.get(scenario).type === 'inbound') throw new Error('Это сценарий для входящих. Выберите исходящий');
  const ex = db.prepare(`SELECT * FROM campaigns WHERE list_id = ? AND status IN ('running','paused','draft')`).get(listId);
  if (ex) { db.prepare(`UPDATE campaigns SET status = 'running' WHERE id = ?`).run(ex.id); return ex; }
  const chain = defaults.chains[scenario] || defaults.chains.sales;
  const r = db.prepare('INSERT INTO campaigns(name, list_id, scenario, chain, daily_limit, status) VALUES(?,?,?,?,?,?)').run(name, listId, scenario, JSON.stringify(chain), dailyLimit, 'running');
  return { id: Number(r.lastInsertRowid), name };
}
function sendToBot({ ids, search_id, niche, start, scenario, daily_limit, auto } = {}) {
  const s = settings();
  scenario = scenario || s.scenario; daily_limit = Number(daily_limit) || s.daily_limit;
  const rows = pickForBot({ ids, search_id, niche });
  if (!rows.length) throw new Error('Некого передавать: у выбранных компаний нет мобильного номера или они уже у бота');
  const byNiche = {};
  for (const l of rows) (byNiche[l.niche] ||= []).push(l);
  const total = { added: 0, updated: 0, skipped_optout: 0, skipped_active: 0, lists: [], campaign_name: '' };
  for (const [nk, ls] of Object.entries(byNiche)) {
    const niche = NICHES[nk] || {};
    const header = ['Телефон', 'Имя', 'Компания', 'Должность', 'Сегмент', 'Город', 'Заметка'].join('\t');
    const body = ls.map(l => { const d = JSON.parse(l.data), b = d.bot; return [b.phone, b.name, l.name, b.position, niche.segment, l.city, b.note].map(clean).join('\t'); });
    const listName = `Поиск: ${niche.segment || nk} · ${new Date().toLocaleDateString('ru-RU', { timeZone: 'Asia/Almaty' })}`;
    const r = importer.importList({ name: listName, text: [header, ...body].join('\n'), segment: niche.segment });
    // одна база на нишу для автопилота: новые контакты дописываются в неё, рассылка та же
    let listId = Number(r.list_id);
    if (auto || start) {
      const key = `leads_list_${nk}_${scenario}`;
      const keep = getSetting(key);
      if (keep && db.prepare('SELECT id FROM lists WHERE id = ?').get(keep)) {
        db.prepare('UPDATE contacts SET list_id = ? WHERE list_id = ?').run(keep, listId);
        db.prepare('DELETE FROM lists WHERE id = ?').run(listId); listId = keep;
      } else { db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(`Поиск клиентов: ${niche.segment || nk}`, listId); setSetting(key, listId); }
    }
    const link = db.prepare(`UPDATE leads SET contact_id = ?, sent_at = ? WHERE id = ?`);
    for (const l of ls) {
      const c = db.prepare('SELECT id FROM contacts WHERE phone = ?').get(normalizePhone(JSON.parse(l.data).bot.phone));
      if (c) link.run(c.id, iso(new Date()), l.id);
    }
    total.added += r.added; total.updated += r.updated; total.skipped_optout += r.skipped_optout; total.skipped_active += r.skipped_active; total.lists.push(listId);
    if (start) total.campaign_name = ensureCampaign({ listId, scenario, dailyLimit: daily_limit, name: `Поиск клиентов: ${niche.segment || nk}` }).name;
  }
  logEvent(null, 'leads_to_bot', { n: rows.length, start: !!start, auto: !!auto });
  return total;
}

// ---------- контакт ЛПР, который узнал бот ----------
// Сотрудник компании дал рабочий номер того, кто отвечает за рекламу: заводим его отдельным контактом в ту же базу
function dmCandidates() {
  return db.prepare(`SELECT l.id lead_id, l.name company, l.niche, c.id contact_id, c.name contact_name, c.list_id, c.campaign_id, json_extract(c.fields, '$.contact_of_dm') dm
    FROM leads l JOIN contacts c ON c.id = l.contact_id WHERE l.dm_contact_id IS NULL AND json_extract(c.fields, '$.contact_of_dm') IS NOT NULL`).all()
    .map(r => ({ ...r, phone: dmPhone(r.dm) })).filter(r => r.phone);
}
function dmPhone(text) {
  const m = String(text || '').match(/(?:\+?7|8)[\s\-()]*\d{3}[\s\-)]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/);
  const n = m && core.normalize(m[0]);
  return n && core.kindOf(n) === 'mobile' ? n : null;
}
function dmName(text) { const m = String(text || '').match(/[А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]+(?:\s+[А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]+)?/u); return m ? m[0] : ''; }
// Сценарий для ЛПР, чей контакт дал коллега: без вопроса «с кем обсудить», сразу к встрече.
// Создаётся один раз, дальше его можно править в «Сценариях».
function referralScenario() {
  const scen = require('../scenarios');
  const saved = getSetting('leads_referral_scenario');
  if (saved && scen.exists(saved)) return saved;
  const sales = scen.get('sales') || {};
  const first = sales.templates?.[0]?.text || sales.first_message || '';
  const intro = (first.match(/^[\s\S]*?Elevision[.!]/) || [])[0] || 'Здравствуйте, {имя}! Меня зовут Асхат, я ассистент компании Elevision.';
  const text = `${intro} Ваш коллега из {компания} подсказал, что рекламой у вас занимаетесь вы. Мы показываем рекламу премиальной аудитории Алматы в лифтах жилых комплексов. Удобно, если коротко расскажу и предложу 20 минут с менеджером?`;
  const d = scen.create({ copy_from: 'sales', name: 'ЛПР по рекомендации коллеги', templates: [{ text }, ...(sales.templates || []).slice(1)], tpl_on: true,
    notes: 'Контакт дал сотрудник компании: этот человек и решает по рекламе. Не спрашивать, кто решает, сразу к пользе и встрече.' });
  scen.approve(d.key);
  setSetting('leads_referral_scenario', d.key);
  return d.key;
}
function followDm(leadId) {
  const r = dmCandidates().find(x => x.lead_id === Number(leadId));
  if (!r) throw new Error('Бот ещё не узнал мобильный номер ЛПР');
  const niche = NICHES[r.niche] || {};
  const note = `Контакт ЛПР по рекламе. Его дал сотрудник ${r.company} в переписке с ботом. Можно сказать: «Ваш коллега подсказал, что рекламой занимаетесь вы». Веди к встрече.`;
  const text = ['Телефон\tИмя\tКомпания\tДолжность\tСегмент\tЗаметка', [r.phone, dmName(r.dm), r.company, 'отвечает за рекламу', niche.segment, note].map(clean).join('\t')].join('\n');
  const res = importer.importList({ name: 'ЛПР от бота', text, segment: niche.segment });
  const c = db.prepare('SELECT id FROM contacts WHERE phone = ?').get(normalizePhone(r.phone));
  // одна база «ЛПР от бота» на нишу и своя рассылка со сценарием «по рекомендации»
  if (c) {
    const scenario = referralScenario(), key = `leads_dm_list_${r.niche}`, keep = getSetting(key);
    let listId = Number(res.list_id);
    if (keep && db.prepare('SELECT id FROM lists WHERE id = ?').get(keep)) {
      db.prepare('UPDATE contacts SET list_id = ? WHERE id = ? AND stage = \'new\'').run(keep, c.id);
      if (!db.prepare('SELECT COUNT(*) n FROM contacts WHERE list_id = ?').get(listId).n) db.prepare('DELETE FROM lists WHERE id = ?').run(listId);
      listId = keep;
    } else { db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(`ЛПР от бота: ${niche.segment || r.niche}`, listId); setSetting(key, listId); }
    ensureCampaign({ listId, scenario, dailyLimit: settings().daily_limit, name: `ЛПР от бота: ${niche.segment || r.niche}` });
  }
  if (c) db.prepare('UPDATE leads SET dm_contact_id = ? WHERE id = ?').run(c.id, r.lead_id);
  // сотрудник своё дело сделал: больше не дожимаем его, бот только ответит, если он напишет сам
  db.prepare(`UPDATE contacts SET stage = 'nurture', next_touch_at = NULL, note = TRIM(COALESCE(note, '') || ' Контакт ЛПР уже получен: этому человеку первым больше не писать, только вежливо ответить, если напишет.'), updated_at = datetime('now')
    WHERE id = ? AND stage IN ('new','contacted','replied','qualified','silent')`).run(r.contact_id);
  logEvent(c?.id ?? null, 'lead_dm_added', { lead_id: r.lead_id });
  return { contact_id: c?.id || null, phone: r.phone, added: res.added + res.updated };
}
function autoFollowDm() {
  const s = settings();
  if (!s.autopilot || !s.follow_dm) return 0;
  let n = 0;
  for (const r of dmCandidates()) { try { followDm(r.lead_id); n++; } catch { /* следующий */ } }
  return n;
}

function exportCsv(niche) {
  const rows = list({ niche });
  const head = ['Оценка', 'Компания', 'Главный ЛПР', 'Роль', 'Номер для бота', 'Кому пишет бот', 'Бюджет', 'Сайт', 'У бота', 'Исключена'];
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return '﻿' + [head, ...rows.map(r => [r.grade, r.name, r.main_name, r.main_role, r.bot_phone ? core.pretty(r.bot_phone) : '', r.bot_kind === 'lpr' ? 'ЛПР' : r.bot_kind === 'company' ? 'компании' : '',
    r.budget_level, r.website, r.bot_stage || '', r.excluded || ''])].map(r => r.map(q).join(';')).join('\r\n');
}
function remove(id) { db.prepare('DELETE FROM leads WHERE id = ?').run(id); }

// ---------- Void: очередь запросов и разбор отчёта ----------
function loadCompanies(niche) {
  const rows = db.prepare(`SELECT id, niche, name, data FROM leads ${niche ? 'WHERE niche = ?' : ''}`).all(...(niche ? [niche] : []));
  return rows.map(r => { const d = JSON.parse(r.data); d.niche = r.niche; d.id = r.id; return d; });
}
function voidQueues({ niche } = {}) {
  const cs = loadCompanies(niche);
  return { people: lpr.voidQueue(cs), companies: lpr.voidCompanyQueue(cs) };
}
function voidForLead(id) {
  const row = db.prepare('SELECT id, niche, name, data FROM leads WHERE id = ?').get(id);
  if (!row) return { people: [], companies: [] };
  const d = JSON.parse(row.data); d.id = row.id; d.niche = row.niche; d.name = row.name;
  return { people: lpr.voidQueue([d]), companies: lpr.voidCompanyQueue([d]) };
}
// Отчёт Void — одностраничное приложение: данные лежат в JSON API по идентификатору отчёта,
// а доступ выдаётся коротким билетом в HTML страницы. Забираем JSON сами, чтобы не копировать вручную.
async function fetchVoidReport(url) {
  const u = new URL(url);
  if (!/(^|\.)void\.ltd$/i.test(u.hostname)) return '';
  const getId = p => (String(p).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0];
  const id = getId(u.pathname) || getId(u.search);
  if (!id) return '';
  let ticket = '';
  const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  const load = ua => fetch(url, { headers: { 'user-agent': ua } }).then(r => r.text()).catch(() => '');
  // служебный user-agent получает облегчённую страницу без данных — тогда перезапрашиваем как браузер
  let page = await load(CONF.defaults.user_agent || BROWSER_UA);
  const extract = html => {
    if (html && html.trim().startsWith('{')) return html;
    // данные отчёта лежат прямо в HTML: <script type="application/json" id="__report_embed__">
    const embed = html.match(/id=["']__report_embed__["'][^>]*>([\s\S]*?)<\/script>/);
    if (embed) { try { JSON.parse(embed[1]); return embed[1]; } catch {} }
    return '';
  };
  let embedded = extract(page);
  if (!embedded && !/__REPORT_TICKET__/.test(page)) { page = await load(BROWSER_UA); embedded = extract(page); }
  if (embedded) return embedded;
  ticket = (page.match(/__REPORT_TICKET__\s*=\s*["']([^"']+)["']/) || [])[1] || '';
  const api = async t => {
    const r = await fetch(`https://${u.hostname}/api/report/${id}?t=${encodeURIComponent(t || '')}`, { headers: { 'user-agent': CONF.defaults.user_agent || 'Mozilla/5.0' } });
    return { ok: r.ok, status: r.status, text: await r.text() };
  };
  let res = await api(ticket);
  if (!res.ok && (res.status === 401 || res.status === 403)) {
    const renewed = await fetch(url, { headers: { 'X-Report-Ticket': 'renew', 'user-agent': CONF.defaults.user_agent || 'Mozilla/5.0' } }).then(r => r.json()).catch(() => null);
    if (renewed?.t) res = await api(renewed.t);
  }
  return res.ok ? res.text : '';
}
function recomputeLead(id) {
  const row = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!row) return null;
  const data = JSON.parse(row.data); const c = { ...data, niche: row.niche, name: row.name };
  lpr.finalize(c);
  const niche = NICHES[row.niche] || {};
  c.card = core.card(c, niche); c.bot = core.botTarget(c, c.card);
  const { card, bot, ...rest } = c;
  db.prepare(`UPDATE leads SET main_name = ?, main_role = ?, bot_phone = ?, bot_kind = ?, data = ?, card = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
    .run(card.main?.name || null, card.main?.role_label || null, bot?.phone || null, bot?.kind || null, JSON.stringify({ ...rest, bot }), JSON.stringify(card), id);
  return c;
}
async function attachVoidReport(id, { name = '', url = '', text = '' } = {}) {
  const row = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!row) throw new Error('Компания не найдена');
  let html = String(text || '').trim();
  if (!html && url) {
    html = await fetchVoidReport(url).catch(() => '') || '';
    if (!html) {
      const http = new net.Http({ userAgent: CONF.defaults.user_agent, delayMs: 0 });
      html = await http.get(url, { robots: false }).catch(() => null) || '';
    }
  }
  if (!html) throw new Error('Пустой отчёт: нет текста и не открылась ссылка');
  const c = recomputeLead(id); // финализирует до прикрепления, чтобы человек уже был в списке
  const report = lpr.parseVoidReport(html);
  if (!report.records && !report.phones.length && !report.emails.length && !report.names.length) throw new Error('В отчёте не найдено ни телефонов, ни email, ни ФИО');
  // если имя не передали, берём единственное / первое подтверждённое ФИО из отчёта
  if (!String(name || '').trim()) name = report.names[0] || c.lpr?.main_name || '';
  if (!String(name || '').trim()) throw new Error('В отчёте несколько людей — укажите ФИО, к кому прикрепить контакт');
  const p = lpr.attachVoid(c, name, report, url, new Date().toISOString().slice(0, 10));
  if (!p) throw new Error('Не удалось прикрепить контакт к человеку');
  lpr.finalize(c);
  const niche = NICHES[row.niche] || {};
  c.card = core.card(c, niche); c.bot = core.botTarget(c, c.card);
  const { card, bot, ...rest } = c;
  db.prepare(`UPDATE leads SET main_name = ?, main_role = ?, bot_phone = ?, bot_kind = ?, data = ?, card = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
    .run(card.main?.name || null, card.main?.role_label || null, bot?.phone || null, bot?.kind || null, JSON.stringify({ ...rest, bot }), JSON.stringify(card), id);
  return { person: p, lpr: c.lpr };
}

module.exports = { niches, cities, settings: publicSettings, saveSettings, startSearch, searches, search, list, summary, get, preview, sendToBot, followDm, autoFollowDm,
  dmCandidates, exportCsv, remove, runPipeline, leadKey, keys, voidQueues, voidForLead, attachVoidReport, fetchVoidReport, _idle: () => !running && !queue.length };
