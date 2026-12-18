'use strict';
// Живой поиск ЛПР без внешних ключей: веб-поиск DuckDuckGo → сайт/страницы → люди и телефоны.
const core = require('../leads/core');
const net = require('../leads/net');
const lpr = require('../leads/lpr');
const twogis = require('./twogis');
const { getSetting } = require('../db');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const DIRS = /(2gis|yandex|google|maps\.|wiki|facebook|instagram|linkedin|youtube|hh\.ru|hh\.kz|avito|kolesa|krisha|olx|wildberries|kaspi|telegram|t\.me|vk\.com|ok\.ru|realtor|farpost|zoon|flamp|satom|tripadvisor|appstore|rustore|play\.google|wikipedia|ru\.ru\/|stat\.gov|egov|adilet|biz\.|info\.|org\.|yellowpages|spr\.kz|kompra|tender|pitomec|spravka)/i;

function http() {
  return new net.Http({ userAgent: UA, delayMs: 400, cacheDir: require('path').join(require('../config').dataDir, 'cache-tg'), cacheDays: 1 });
}

const linkedin = require('../leads/linkedin');
function keys() {
  const g = (name, env) => (process.env[env] || getSetting(name) || '').trim();
  return { serpapi: g('serpapi_key', 'SERPAPI_KEY'), brave: g('brave_key', 'BRAVE_API_KEY'), cseKey: g('cse_key', 'GOOGLE_CSE_KEY'), cseCx: g('cse_cx', 'GOOGLE_CSE_CX') };
}
const _cache = new Map();
const ENGINES = [
  ['ddg-html', 'https://html.duckduckgo.com/html/', q => ({ q, kl: 'kz-ru' })],
  ['bing', 'https://www.bing.com/search', q => ({ q, setlang: 'ru', cc: 'KZ', count: 20 })],
  ['brave', 'https://search.brave.com/search', q => ({ q })],
  ['yahoo', 'https://search.yahoo.com/search', q => ({ p: q })],
  ['google', 'https://www.google.com/search', q => ({ q, hl: 'ru', num: 20 })],
  ['mojeek', 'https://www.mojeek.com/search', q => ({ q })],
  ['startpage', 'https://www.startpage.com/sp/search', q => ({ query: q })],
];
const OWN = /(duckduckgo\.com|bing\.com|brave\.com|yahoo\.com|google\.|mojeek\.com|startpage\.com|yandex\.|searx|facebook\.com\/l\.php|r\.search\.yahoo)/i;
// универсальный разбор HTML выдачи: любые внешние ссылки с текстом
function parseAny(html, limit = 20) {
  const out = []; const seen = new Set();
  const re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,600}?)<\/a>/gi; let m;
  while ((m = re.exec(html)) && out.length < limit * 3) {
    let u = m[1].replace(/&amp;/g, '&');
    try { u = decodeURIComponent(u); } catch { /* */ }
    // редиректы поисковиков
    if (/^\/url\?q=/.test(u) || /duckduckgo\.com\/l\//.test(u) || /yahoo\.com.*?\/RU=/.test(u)) {
      try { const x = new URL(u, 'https://x.test/'); const q = x.searchParams.get('q') || x.searchParams.get('uddg') || (u.match(/\/RU=([^/]+)/) || [])[1]; if (q) u = decodeURIComponent(q); } catch { /* */ }
    }
    if (!/^https?:\/\//i.test(u) || OWN.test(u)) continue;
    const title = core.htmlText(m[2] || '').replace(/\s+/g, ' ').trim();
    if (!title || title.length < 2) continue;
    if (seen.has(u)) continue; seen.add(u);
    out.push({ url: u, title, snippet: '' });
  }
  return out;
}
async function engineFetch(name, url, params) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const u = new URL(url); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const r = await fetch(u, { signal: ctl.signal, headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' } });
    if (!r.ok) return [];
    const html = await r.text();
    if (html.length < 400) return [];
    return parseAny(html);
  } catch { return []; } finally { clearTimeout(t); }
}
async function ddg(query, n = 10) {
  const ck = query.toLowerCase();
  if (_cache.has(ck)) return _cache.get(ck).slice(0, n);
  let results = [];
  // 1) общий модуль: платные ключи (SerpAPI/Brave/CSE) либо бесплатные движки
  try { results = (await linkedin.searchWeb(http(), query, { keys: keys(), timeout: 12000 })).results || []; } catch { results = []; }
  // 2) собственные бесплатные движки — параллельно, пока не наберём достаточно
  if (results.length < Math.min(n, 5)) {
    const got = await Promise.all(ENGINES.map(([name, url, p]) => engineFetch(name, url, p(query))));
    const seen = new Set(results.map(r => r.url));
    for (const list of got) for (const r of list) { if (!seen.has(r.url)) { seen.add(r.url); results.push(r); } }
  }
  const out = []; const seen = new Set();
  for (const r of results) {
    if (!r || !r.url || seen.has(r.url)) continue;
    seen.add(r.url); out.push({ url: r.url, title: core.htmlText(r.title || ''), snippet: core.htmlText(r.snippet || '') });
    if (out.length >= 40) break;
  }
  _cache.set(ck, out); setTimeout(() => _cache.delete(ck), 10 * 60e3).unref?.();
  return out.slice(0, n);
}
async function ddgLite(query) { return engineFetch('ddg', 'https://html.duckduckgo.com/html/', { q: query, kl: 'kz-ru' }); }

const clean = s => String(s || '').replace(/\s*[|—–-]\s*(.+)$/, (all, tail) => tail.length < 60 ? '' : all).replace(/\s+/g, ' ').trim();
const pretty = n => core.pretty(core.normalize(n) || n);

function titles(t) { return String(t || '').split(/\s*[|—–|«»]\s*/).map(s => s.trim()).filter(Boolean); }

// Находит сайт компании по названию через веб-поиск
async function findSite(name, city) {
  const q = `${name} ${city || 'Казахстан'} официальный сайт`;
  const res = await ddg(q, 10);
  const words = String(name).toLowerCase().replace(/[«»"']/g, '').split(/[\s,.\-]+/).filter(w => w.length > 2);
  const cand = res.filter(r => !DIRS.test(r.url));
  if (!cand.length) return '';
  const score = r => {
    let host = ''; try { host = new URL(r.url).host.replace(/^www\./, '').toLowerCase(); } catch { /* */ }
    let s = 0;
    if (/\.kz$|\.com$|\.ru$|\.org$|\.net$/i.test(host)) s += 1;
    if (host.endsWith('.kz')) s += 1;
    for (const w of words) if (host.includes(w.slice(0, Math.max(4, Math.floor(w.length * 0.7))))) s += 3;
    if (/katalog|sprav|list|top-?10|rejting/i.test(r.url)) s -= 2;
    return s;
  };
  cand.sort((a, b) => score(b) - score(a));
  const best = cand[0];
  try { return score(best) >= 1 ? new URL(best.url).origin : ''; } catch { return ''; }
}

// Из страницы достаём телефоны/email рядом с ФИО
function contactsNear(html, url, name) {
  const text = core.htmlText(html);
  const words = String(name).toLowerCase().split(/\s+/).filter(w => w.length > 2);
  const pos = text.toLowerCase().indexOf(words.find(w => w.length > 4) || words[0] || '');
  const win = pos >= 0 ? text.slice(Math.max(0, pos - 400), pos + 1200) : text;
  const phones = core.findPhones(win).map(pretty).filter(Boolean);
  const emails = (win.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) || []).map(e => e.toLowerCase()).filter(e => !/\.(png|jpg|jpeg|webp|svg)$/.test(e));
  return { phones: [...new Set(phones)], emails: [...new Set(emails)], url, text: win };
}

const ROLE_RANK = { marketer: 8, marketing: 7, pr: 7, commercial: 6, owner: 5, ceo: 4, procurement: 3, finance: 2 };
// opts.all — режим «все люди компании по ссылке на сайт»: отдаём всех, кого нашли, с должностью
function companyContacts(c, opts = {}) {
  const out = [];
  const all = !!opts.all;
  const people = (c.people || []).filter(p => {
    if (!lpr._looksPersonName(p.name)) return false;
    if (all) return p.position || (p.phone || p.email);
    return !!p.position;
  });
  people.sort((a, b) => (all ? (ROLE_RANK[b.role] || 0) - (ROLE_RANK[a.role] || 0) : 0) || ((b.phone ? 4 : 0) + (b.email ? 2 : 0) + (b.confidence || 0)) - ((a.phone ? 4 : 0) + (a.email ? 2 : 0) + (a.confidence || 0)));
  for (const p of people.slice(0, all ? (opts.limit || 60) : 8)) {
    const hasDirect = !!(p.phone || p.email);
    const ip = {
      company: c.name, website: c.website || '', name: p.name, position: p.position || '', role: core.ROLE_LABELS[p.role] || p.role || '',
      phone: p.phone ? pretty(p.phone) : '', email: p.email || p.email_guess || '', email_guess: !!p.email_guess && !p.email,
      type: p.contact_type || (p.phone ? 'рабочий мобильный' : p.email || p.email_guess ? 'рабочий email' : ''),
      source: p.source || c.website || '', confidence: p.confidence || 1,
      status: hasDirect ? (p.status || 'готов для бота') : 'нужен Void (проверить телефон/почту)', kind: 'lpr',
      instagram: p.instagram || '', linkedin: p.linkedin || '',
    };
    if (!hasDirect || all) { try { ip.void_prompt = lpr.voidPrompt(p, c); } catch { /* */ } }
    out.push(ip);
  }
  // общий телефон компании, если личных номеров мало
  if (!out.some(x => x.phone)) {
    for (const ph of (c.phones || []).slice(0, 2)) {
      out.push({ company: c.name, website: c.website || '', name: '', position: 'общий номер компании', role: '', phone: pretty(ph.number), email: '', email_guess: false, type: ph.kind === 'mobile' ? 'мобильный компании' : 'общий номер', source: c.website || '', confidence: 2, status: 'маршрут через бота', kind: 'company' });
    }
  }
  if (!out.length && (c.emails || []).length) out.push({ company: c.name, website: c.website || '', name: '', position: 'общий e-mail компании', role: '', phone: '', email: c.emails[0], email_guess: false, type: 'общий e-mail', source: c.website || '', confidence: 1, status: 'только компания', kind: 'company' });
  return out;
}

// Вход — ссылка на сайт компании: изучаем сайт целиком (команда, о нас, контакты, филиалы, вакансии),
// плюс пресса, hh.kz, LinkedIn и Instagram. Отдаём ВСЕХ людей: ФИО, должность, контакты.
function nameFromHtml(html, domain) {
  const txt = s => core.htmlText(s).replace(/\s+/g, ' ').trim();
  const pick = (re) => { const m = html.match(re); return m ? txt(m[1]) : ''; };
  const og = pick(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{2,80})["']/i) || pick(/<meta[^>]+content=["']([^"']{2,80})["'][^>]+property=["']og:site_name["']/i);
  const title = pick(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
  const bad = /^(главная|home|официальный сайт|о компании|о нас|добро пожаловать|welcome|site|index)$/i;
  const parts = [og, ...(title ? title.split(/\s*[|—–·•:]\s*|\s+-\s+/) : [])]
    .map(s => String(s || '').replace(/^(ТОО|АО|ООО|ИП|Company|LLP|JSC)\s+/i, '').trim())
    .filter(s => s.length >= 3 && s.length <= 60 && !bad.test(s) && !/\.(kz|com|ru|net|org)$/i.test(s));
  return parts[0] || domain;
}

// Не ждём бесконечно: у поиска людей по компании есть общий бюджет времени.
// Что успели собрать — то и отдаём, остальное дособерём в следующий раз.
const RESEARCH_BUDGET_MS = Number(process.env.RESEARCH_BUDGET_MS || 80000);
async function researchWithin(http, c, opts, budget = RESEARCH_BUDGET_MS) {
  const p = lpr.research(http, c, opts);
  p.catch(() => {});
  let timer;
  const timeout = new Promise(res => { timer = setTimeout(() => res('__timeout__'), budget); });
  try {
    const lg = await Promise.race([p, timeout]);
    if (lg === '__timeout__') { c.notes.push('поиск остановлен по времени, показаны найденные люди'); return { timeout: true, people: (c.people || []).length }; }
    return lg;
  } finally { clearTimeout(timer); }
}
// имя компании из домена: audi-almaty.kz → Audi Almaty (для поиска людей в LinkedIn/прессе)
function nameFromDomain(domain) {
  const label = String(domain || '').replace(/^www\./, '').split('.').slice(0, -1).pop() || '';
  const words = label.split(/[-_]+/).filter(w => /^[a-z]{2,}$/i.test(w) && !/^(kz|ru|com|net|org|info|site|online|group|company|official|auto|shop|store)$/i.test(w));
  if (!words.length) return '';
  return words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

async function searchSite({ query, name, city }, onProgress = () => {}) {
  const h = http();
  let url = String(query || '').trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let u; try { u = new URL(url); } catch { throw new Error('Некорректная ссылка на сайт'); }
  const domain = u.host.replace(/^www\./, '');
  onProgress(`Изучаю сайт ${domain} — ищу всех людей компании`);
  let companyName = (name || '').trim();
  if (!companyName) {
    let html = ''; try { html = await h.get(u.href, { timeout: 15000 }); } catch { /* */ }
    companyName = nameFromHtml(html || '', domain);
  }
  // заголовок вида «Официальный дилер Audi в г. Алматы» плохо ищется в LinkedIn — берём короткое имя из домена
  const searchName = (!name && /[.]|\bв\s+г\.|официальн|дилер|сайт|интернет-магазин/i.test(companyName)) ? (nameFromDomain(domain) || companyName) : companyName;
  const c = core.newCompany(companyName, city || 'Алматы');
  c.name = searchName || companyName;
  c.website = u.href;
  try { await net.profileSite(h, c, 4); } catch { /* */ }
  try {
    const hhArea = city && /астан/i.test(city) ? 'astana' : 'almaty';
    const lg = await researchWithin(h, c, { area: hhArea, maxPages: 30, maxArticles: 3, doNews: true, doHh: true, doTg: true, doLinkedin: true, linkedinKeys: keys(), maxLinkedinQueries: 4, timeout: 12000, siteBudget: 25000 });
    c.lpr_log = lg;
  } catch (e) { c.notes.push('ошибка: ' + e.message); }
  if (process.env.SEARCH_DEBUG !== '0') console.log('[site]', url, '| name:', companyName, '| people:', c.people.length, '|', JSON.stringify(c.lpr_log || {}).slice(0, 600));
  let rows = companyContacts(c, { all: true, limit: 60 });
  // люди без должности из Instagram-подписчиков — не люди компании, убираем
  rows = rows.filter(x => !(/подписчик|instagram/i.test(x.position || '') && !x.phone && !x.email));
  // «должность» из новостного заголовка («... подарил Audi Q8 отцу») — не должность
  rows = rows.filter(x => !(x.position && (x.position.length > 48 || /(подарил|подарила|рассказал|заявил|назначил|получил|купил|продал|победил|посетил|вручил|подарила|объявил)/i.test(x.position))));
  const hint = { phones: (c.phones || []).map(p => p.number), emails: c.emails || [], websites: [c.website], address: '' };
  if (!rows.length) rows = mergeHintContacts(rows, companyName, hint);
  return { contacts: rows, companies: [{ name: companyName, website: c.website, status: c.lpr?.status || '', reason: c.lpr?.reason || '', people: (c.people || []).length }], site: url };
}

async function researchCompany(h, name, city, onProgress, hint) {
  const c = core.newCompany(name, city || 'Алматы');
  onProgress(`Ищу сайт: ${name}`);
  c.website = (hint && hint.websites && hint.websites[0]) || await findSite(name, city);
  if (hint && hint.phones) c.phones.push(...hint.phones.map(p => ({ number: p, kind: 'mobile' })));
  if (hint && hint.emails) c.emails.push(...hint.emails);
  if (hint && hint.instagram) c.instagram = hint.instagram.replace(/^@/, '');
  if (hint && hint.socials && hint.socials.length) c.social = hint.socials.slice(0, 6);
  if (!c.website && !c.instagram) { c.notes.push('сайт не найден в веб-поиске'); return { company: c, contacts: [], hint }; }
  if (c.website) { try { await net.profileSite(h, c, 4); } catch { /* */ } }
  try {
    onProgress(c.website ? `Изучаю сайт ${new URL(c.website).host}` : `Изучаю Instagram @${c.instagram}`);
    const hhArea = city && /астан/i.test(city) ? 'astana' : 'almaty';
    const lk = keys(); const hasLi = true;
    const lg = await researchWithin(h, c, { area: hhArea, maxPages: 8, maxArticles: 2, doNews: true, doHh: true, doTg: false, doLinkedin: hasLi, linkedinKeys: lk, maxLinkedinQueries: 2, timeout: 9000, siteBudget: 25000 }, 60000);
    c.lpr_log = lg;
  } catch (e) { c.notes.push('ошибка: ' + e.message); }
  if (process.env.SEARCH_DEBUG !== '0') console.log('[company]', name, '| site:', c.website || '-', '| people:', c.people.length, '|', JSON.stringify(c.lpr_log || {}).slice(0, 600));
  return { company: c, contacts: companyContacts(c), hint };
}

// Контакты компании из каталога 2ГИС (когда персональных ЛПР не нашли или их мало)
function directoryRows(name, hint) {
  const out = [];
  if (!hint) return out;
  const src = '2GIS';
  for (const ph of (hint.phones || []).slice(0, 2)) {
    out.push({ company: name, website: (hint.websites || [])[0] || '', name: '', position: 'компания, телефон из 2ГИС', role: '', phone: pretty(ph), email: '', email_guess: false, type: 'мобильный/рабочий компании', source: src, confidence: 3, status: 'готов для бота', kind: 'company', address: hint.address || '' });
  }
  for (const em of (hint.emails || []).slice(0, 2)) {
    out.push({ company: name, website: (hint.websites || [])[0] || '', name: '', position: 'компания, e-mail из 2ГИС', role: '', phone: '', email: em, email_guess: false, type: 'общий e-mail', source: src, confidence: 3, status: 'готов для бота', kind: 'company', address: hint.address || '' });
  }
  return out;
}
function mergeHintContacts(rows, name, hint) {
  const dir = directoryRows(name, hint);
  if (!dir.length) return rows;
  const hasPhone = rows.some(x => x.phone);
  const hasEmail = rows.some(x => x.email);
  const extra = dir.filter(d => (d.phone && !hasPhone) || (d.email && !hasEmail));
  // если персональных строк нет вовсе — отдаём все контакты 2ГИС
  return rows.length ? rows.concat(extra) : dir;
}

async function pool(items, limit, fn, onEach) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: e.message, item: items[k] }; } if (onEach) onEach(k); }
  }));
  return out;
}

async function searchCompany({ query, city, limit = 10 }, onProgress = () => {}) {
  const h = http();
  const names = Array.isArray(query) ? query : [query];
  const contacts = []; const companies = [];
  let done = 0;
  await pool(names.slice(0, limit), 2, async (name) => {
    onProgress(`Ищу компанию: ${name}`);
    let hint = null;
    try { hint = await twogis.findCompany(name, city); } catch { /* */ }
    const r = await researchCompany(h, name, city, onProgress, hint);
    companies.push({ name: (hint && hint.name) || name, website: r.company.website || '', status: r.company.lpr?.status || '', reason: r.company.lpr?.reason || '', people: (r.company.people || []).length, address: hint?.address || '' });
    contacts.push(...mergeHintContacts(r.contacts, name, hint));
    onProgress(`Готово: ${name} (${++done}/${names.length})`);
  });
  return { contacts: dedupe(contacts), companies };
}

async function searchPerson({ query, city, company }, onProgress = () => {}) {
  const h = http();
  const name = query;
  onProgress(`Ищу ${name} в открытых источниках`);
  const res = await ddg(`${name} ${company || ''} ${city || ''} контакты`.trim(), 8);
  const candidates = res.filter(r => !DIRS.test(r.url)).slice(0, 5);
  if (company && candidates.length) {
    const site = await findSite(company, city);
    if (site && !candidates.some(r => r.url.startsWith(site))) candidates.unshift({ url: site, title: company });
  }
  const contacts = [];
  const seen = new Set();
  for (const r of candidates) {
    const html = await h.get(r.url, { timeout: 10000 });
    if (!html) continue;
    onProgress(`Читаю ${new URL(r.url).host}`);
    const near = contactsNear(html, r.url, name);
    const people = lpr.extractPeople(html, r.url).filter(p => lpr.samePerson(p.name, name));
    const p = people[0] || {};
    const phone = p.phone ? pretty(p.phone) : near.phones[0] || '';
    const email = p.email || near.emails[0] || '';
    if (!phone && !email && !p.position) continue;
    const key = (phone || email || p.position) + '';
    if (seen.has(key)) continue; seen.add(key);
    contacts.push({ company: company || (near.text.match(/ООО|ТОО|АО|Компания/i) ? '' : ''), website: new URL(r.url).origin, name, position: p.position || '', role: p.role ? core.ROLE_LABELS[p.role] || p.role : '', phone, email, email_guess: false, type: phone ? 'мобильный / рабочий' : email ? 'рабочий email' : '', source: r.url, confidence: p.confidence || (phone ? 3 : 2), status: phone || email ? 'готов для бота' : 'только имя', kind: 'lpr' });
  }
  if (!contacts.length) contacts.push({ company: company || '', website: '', name, position: '', role: '', phone: '', email: '', email_guess: false, type: '', source: res[0]?.url || '', confidence: 1, status: 'только имя', kind: 'lpr' });
  return { contacts: dedupe(contacts) };
}

const CITIES = { 'алматы': [43.12, 76.65, 43.42, 77.15], 'астана': [51.0, 71.2, 51.3, 71.7], 'шымкент': [42.2, 69.4, 42.5, 69.8], 'караганда': [49.7, 72.4, 49.95, 72.7], 'актобе': [50.2, 56.9, 50.4, 57.3], 'тараз': [42.85, 71.2, 43.0, 71.5], 'павлодар': [52.2, 76.8, 52.4, 77.0], 'семей': [50.35, 80.1, 50.5, 80.35], 'атырау': [47.05, 51.8, 47.15, 52.0], 'костанай': [53.15, 63.5, 53.3, 63.7], 'усть-каменогорск': [49.9, 82.5, 50.05, 82.75] };
const OSM_TAGS = [
  [/стоматолог|зубн|дантист|dent/i, ['amenity=dentist', 'healthcare=dentist']],
  [/клиник|медиц|больниц|госпитал|поликлиник|диагност|лаборатор/i, ['amenity=clinic', 'healthcare=clinic', 'amenity=doctors', 'healthcare=centre']],
  [/ресторан|кафе|бар|кофейн|пиццер|суши|фастфуд|пекарн/i, ['amenity=restaurant', 'amenity=cafe', 'amenity=bar', 'amenity=fast_food', 'shop=bakery']],
  [/салон|красот|парикмахер|барбер|ногтев|маникюр|косметолог|спа/i, ['shop=beauty', 'shop=hairdresser', 'shop=barber', 'leisure=spa']],
  [/фитнес|спортзал|тренаж|йог|бассейн|спорткомплекс/i, ['leisure=fitness_centre', 'leisure=sports_centre']],
  [/автосервис|автомойк|шиномонтаж|сто\b|автомастерск|ремонт авто/i, ['shop=car_repair', 'shop=car_wash', 'shop=tyres']],
  [/отел|гостиниц|хостел/i, ['tourism=hotel', 'tourism=hostel', 'tourism=motel']],
  [/аптек/i, ['amenity=pharmacy']],
  [/банк|микрофинанс|мфо/i, ['amenity=bank']],
  [/юрид|адвокат|нотариус|юрист/i, ['office=lawyer', 'office=notary']],
  [/недвижим|риелтор|агентств недвижим|застройщик|строительн/i, ['office=estate_agent', 'office=construction_company', 'office=company']],
  [/мебель/i, ['shop=furniture']],
  [/цвет|флорист|букет/i, ['shop=florist']],
  [/детск.*сад|садик/i, ['amenity=kindergarten']],
  [/школ|образован|курсы|учебн/i, ['amenity=school', 'amenity=language_school', 'amenity=college']],
  [/магазин|супермаркет|продукт|минимаркет/i, ['shop=supermarket', 'shop=convenience', 'shop=department_store']],
  [/одежд|бутик|мод/i, ['shop=clothes']],
  [/электроник|техник|компьютер/i, ['shop=electronics', 'shop=computer']],
  [/печат|типограф|полиграф/i, ['shop=copyshop', 'craft=printer']],
];
const OSM_CACHE_TTL = 12 * 3600e3;
async function osmNiche(q, city, limit = 40) {
  const cacheKey = 'osm:' + String(q).toLowerCase() + ':' + String(city || '').toLowerCase();
  const cached = _cache.get(cacheKey);
  if (cached && Date.now() - cached.ts < OSM_CACHE_TTL) return cached.names;
  const bbox = CITIES[String(city || '').toLowerCase().trim()] || CITIES['алматы'];
  const bb = bbox.join(',');
  const tags = (OSM_TAGS.find(([re]) => re.test(q)) || [])[1];
  let sel = '';
  if (tags) {
    for (const t of tags) { const [k, v] = t.split('='); for (const kind of ['node', 'way']) sel += `${kind}["${k}"="${v}"](${bb});`; }
  } else {
    const kw = String(q).trim().replace(/["\\]/g, '').split(/\s+/)[0];
    for (const kind of ['node', 'way']) sel += `${kind}["name"~"${kw}",i](${bb});`;
  }
  const query = `[out:json][timeout:45];(${sel});out tags center 200;`;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
  const wait = [2000, 5000, 10000];
  for (let attempt = 0; attempt <= wait.length; attempt++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 25000);
    try {
      const r = await fetch(MIRRORS[attempt % MIRRORS.length], { method: 'POST', signal: ctl.signal, headers: { 'User-Agent': 'elevision-sales-system/1.0', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) });
      if (!r.ok) throw new Error('http ' + r.status);
      const data = await r.json();
      const out = []; const seen = new Set();
      for (const el of data.elements || []) {
        let nm = (el.tags?.name || el.tags?.['name:ru'] || el.tags?.['name:en'] || '').trim();
        nm = nm.replace(/^(стоматолог\w*\s+клиника|стоматология|dental clinic|dental|клиника|аптека|кафе|ресторан|салон)\s+[«"']?/i, '').replace(/[»"']$/, '').trim();
        if (!nm || nm.length < 3 || nm.length > 60 || seen.has(nm.toLowerCase())) continue;
        if (/^(стоматолог\w*|клиника|аптека|кафе|ресторан|салон|магазин|банк|центр)$/i.test(nm)) continue;
        seen.add(nm.toLowerCase()); out.push(nm);
        if (out.length >= limit) break;
      }
      if (out.length) { _cache.set(cacheKey, { ts: Date.now(), names: out }); return out; }
      throw new Error('empty');
    } catch { if (attempt < wait.length) await sleep(wait[attempt]); } finally { clearTimeout(t); }
  }
  return [];
}
const DIRHOSTS = /(idoctor|103\.kz|docdoc|medelement|zoon|flamp|2gis|kompra|bankchart|korter|satu\.kz|farpost|realtor|kolesa|krisha|olx|avito|yellowpages|spr\.kz|zapis|med24|medservice|prodoctorov|stom\.kz|stomatolog\.kz\/)/i;
const STOP = /(список|топ-?\d|лучшие|рейтинг|каталог|компании|организации|адреса|телефоны|отзывы|цены|услуги|как |что |где |купить|рядом|сколько стоит|\d+ (клиник|компаний)|в алматы -|в астане -|newsletter)/i;
async function nicheCompanies(q, city, limit) {
  // 1) OpenStreetMap: реальные компании города в нужной категории
  const osm = (await osmNiche(q, city, limit * 3)).filter(n => !STOP.test(n));
  if (osm.length) return osm.slice(0, limit);
  // 2) запасной путь — веб-поиск
  const queries = [`${q} ${city || 'Алматы'} компании`, `${q} ${city || 'Алматы'} адреса сайты`];
  const found = new Map();
  for (const query of queries) {
    const res = await ddg(query, 15);
    for (const r of res) {
      let host = ''; try { host = new URL(r.url).host.replace(/^www\./, ''); } catch { continue; }
      if (DIRS.test(host) || DIRS.test(r.url) || DIRHOSTS.test(host) || found.has(host)) continue;
      const title = titles(r.title).find(t => t.length > 2 && t.length < 60 && !STOP.test(t)) || '';
      if (!title) continue;
      found.set(host, title.replace(/^(ТОО|АО|ИП|Компания)\s+/i, '').trim());
      if (found.size >= limit) break;
    }
    if (found.size >= limit) break;
  }
  return [...found.values()].slice(0, limit);
}

// 2ГИС: реальные компании ниши в городе с телефонами, email и сайтами
async function niche2gis(q, city, limit) {
  const list = await twogis.items(q, city, Math.min(50, Math.max(limit * 2, limit + 6)));
  const out = []; const seen = new Set();
  for (const it of list) {
    if (!it.name || STOP.test(it.name)) continue;
    const k = it.name.toLowerCase();
    if (seen.has(k)) continue; seen.add(k); out.push(it);
    if (out.length >= limit) break;
  }
  return out;
}

async function searchNiche({ query, city, limit = 10 }, onProgress = () => {}) {
  const h = http();
  onProgress(`Ищу компании в нише: ${query}`);
  const found = await niche2gis(query, city, limit);
  let names = found.map(x => x.name);
  let hints = new Map(found.map(x => [x.name, x]));
  if (!names.length) {
    names = await nicheCompanies(query, city, limit);
    hints = new Map();
  }
  if (!names.length) throw new Error('Не нашёл компаний в этой нише. Попробуйте написать иначе, например «стоматологии Алматы»');
  const contacts = [], companies = [];
  let done = 0;
  // параллельно, но не больше 3 сайтов одновременно
  await pool(names, 3, async (name) => {
    const hint = hints.get(name) || null;
    const r = await researchCompany(h, name, city, onProgress, hint);
    companies.push({ name, website: r.company.website || (hint?.websites || [])[0] || '', status: r.company.lpr?.status || '', reason: r.company.lpr?.reason || '', people: (r.company.people || []).length, phones: hint?.phones || [], address: hint?.address || '' });
    contacts.push(...mergeHintContacts(r.contacts, name, hint));
    done++; onProgress(`Изучил ${done} из ${names.length}: ${name}`);
  });
  return { contacts: dedupe(contacts), companies };
}

function dedupe(list) {
  const seen = new Set(); const out = [];
  for (const x of list) {
    const k = [(x.name || '').toLowerCase(), (x.phone || x.email || '').replace(/\D/g, '')].join('|');
    if (seen.has(k)) continue; seen.add(k); out.push(x);
  }
  return out.sort((a, b) => (b.phone ? 2 : 0) - (a.phone ? 2 : 0) || (b.email ? 1 : 0) - (a.email ? 1 : 0) || (b.confidence || 0) - (a.confidence || 0));
}

async function run(intent, onProgress) {
  const kind = intent.kind;
  if (kind === 'person') return searchPerson(intent, onProgress);
  if (kind === 'company') return searchCompany(intent, onProgress);
  if (kind === 'niche') return searchNiche(intent, onProgress);
  if (kind === 'site') return searchSite(intent, onProgress);
  throw new Error('Не понял запрос');
}

module.exports = { run, ddg, findSite, niche2gis, twogis, searchSite, _companyContacts: companyContacts, _parseAny: parseAny, _osmNiche: osmNiche, dedupe };
