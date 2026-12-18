'use strict';
// Поиск ЛПР в LinkedIn: поисковик (SerpAPI / Brave / Google CSE) или бесплатные
// движки, находим ссылки на профили linkedin.com/in, разбираем ФИО и должность из
// заголовка выдачи, проверяем, что профиль про эту компанию, и отдаём людей.
const core = require('./core');

const TARGET = ['marketing', 'marketer', 'pr', 'commercial', 'ceo', 'owner'];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const STOP = new Set(['linkedin', 'group', 'company', 'holding', 'холдинг', 'тоо', 'llp', 'ltd', 'inc', 'the', 'and', 'компания', 'филиал', 'сеть',
  'центр', 'клиника', 'салон', 'ресторан', 'кафе', 'бар', 'отель', 'гостиница', 'банк', 'школа', 'академия', 'алматы', 'астана', 'казахстан', 'group', 'медиа', 'media']);
const POS_HINT = /(директор|руководител|менеджер|маркетолог|специалист|начальник|главн|коммерческ|основател|владел|президент|\bceo\b|\bcfo\b|\bcmo\b|founder|owner|manager|director|\bhead\b|\blead\b|specialist|marketer|officer|\bpr\b|smm|brand|маркетинг|marketing|продаж|sales)/i;

// ---------- разбор HTML / выдачи ----------
function decode(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
    if (k === 'quot') return '"'; if (k === 'apos') return "'"; if (k === 'nbsp') return ' ';
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    try { return String.fromCodePoint(code); } catch { return m; }
  });
}
function stripTags(html) {
  const clean = x => String(x || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return decode(clean(decode(clean(html)))).replace(/\s+/g, ' ').trim();
}
function resolveUrl(href, base) {
  let h = decode(href).trim();
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h, base);
    if (/google\./i.test(u.hostname) && u.pathname === '/url' && u.searchParams.get('q')) return u.searchParams.get('q');
    if (/duckduckgo\.com$/i.test(u.hostname) && u.searchParams.get('uddg')) return u.searchParams.get('uddg');
    return u.href;
  } catch { return ''; }
}
const cleanProfileUrl = u => String(u || '').replace(/[?#].*$/, '').replace(/\/+$/, '');

// ссылки на профили LinkedIn из HTML страницы выдачи
function extractResults(html, base = 'https://www.google.com/') {
  const out = [], seen = new Set();
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const url = cleanProfileUrl(resolveUrl(m[1], base));
    if (!/^https?:\/\/([a-z]{2,3}\.)?linkedin\.com\/(in|company)\//i.test(url)) continue;
    if (seen.has(url)) continue; seen.add(url);
    const title = stripTags(m[2]);
    const snip = stripTags(html.slice(re.lastIndex, re.lastIndex + 900)).slice(0, 240);
    out.push({ url, title, snippet: snip });
  }
  return out;
}
// RSS-выдача Bing
function parseRss(xml) {
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/gi; let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const pick = tag => { const r = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(b); return r ? stripTags(r[1]) : ''; };
    const url = cleanProfileUrl(pick('link'));
    if (url) out.push({ url, title: pick('title'), snippet: pick('description') });
  }
  return out;
}

// ---------- разбор заголовка профиля ----------
const COMPANY_WORD = /^(group|company|holding|clinic|bank|school|hotel|restaurant|agency|studio|media|university|llp|ltd|inc|тоо|групп|холдинг|компани|клиник|банк|школ|отель|ресторан|агентств|студи|медиа|университет)$/i;
function looksPersonName(s) {
  const w = String(s || '').trim().split(/\s+/);
  if (w.length < 2 || w.length > 4) return false;
  if (!w.every((x, i) => /^[\p{Lu}][\p{L}'’.-]*$/u.test(x) || (i === 0 && /^[\p{Ll}][\p{L}'’.-]{2,}$/u.test(x) && /^[\p{Lu}]/u.test(w[1] || '')))) return false;
  if (w.some(x => COMPANY_WORD.test(x.replace(/[.,]/g, '')))) return false;
  return !/^(linkedin|marketing|director|manager|head|ceo)$/i.test(w[0]);
}
// должности не по нашей функции: HR, финансы, юристы, врачи, IT и т.п.
const OTHER_FUNC = /(^|[^\p{L}])(hr|human resources|кадр|персонал|recruit|финанс|бухгалт|юрист|юридич|врач|доктор|медицин|стоматолог|ит|инженер|техническ|логист|производств|строительн|офис-менеджер|администратор|ассистент|секретарь|водител|охран|продавец|кассир|product|разработчик|developer|analyst|аналитик)([^\p{L}]|$)/iu;
const OWN_FUNC = /маркетинг|marketing|маркетолог|marketer|бренд|brand|реклам|advertis|\bpr\b|пиар|коммуникац|communication|smm|digital|медиа|media|cmo/i;
// «Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn»
function parseTitle(rawTitle) {
  let t = String(rawTitle || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/^LinkedIn[:\s]+/i, '').trim();
  t = t.replace(/\s*[|·]\s*LinkedIn.*$/i, '').replace(/\s+[-–—]\s*LinkedIn.*$/i, '').trim();
  if (!t) return null;
  const parts = t.split(/\s+[-–—|•·]\s+/).map(x => x.trim()).filter(Boolean);
  let name = parts[0] || '';
  if (!looksPersonName(name)) {
    const alt = parts.find(looksPersonName);
    if (!alt) return null;
    name = alt;
  }
  const rest = parts.filter(x => x !== name);
  let position = '', company = '';
  for (const seg of rest) {
    const at = seg.match(/^(.+?)\s+(?:в|at|@)\s+(.+)$/i);
    if (at && POS_HINT.test(at[1]) && !position) { position = at[1].trim(); if (!company) company = at[2].trim(); continue; }
    if (!position && POS_HINT.test(seg)) { position = seg; continue; }
    if (!company) company = seg;
  }
  return { name, position, company };
}

// ---------- проверка, что профиль про эту компанию ----------
function companyTokens(c) {
  const all = String(c.name || '').toLowerCase().replace(/[«»"'()]/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 2 && !STOP.has(w));
  let words = all.filter(w => w.length >= 4);
  if (!words.length) words = all;
  const dom = String(c.website || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].split('.')[0];
  if (dom && dom.length >= 4 && !STOP.has(dom)) words.push(dom);
  return [...new Set(words)];
}
function mentionsCompany(text, c) {
  const toks = companyTokens(c);
  if (!toks.length) return true;
  const s = String(text || '').toLowerCase();
  const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return toks.some(t => t.length >= 4 ? s.includes(t) : new RegExp(`(^|[^\\p{L}])${esc(t)}([^\\p{L}]|$)`, 'u').test(s));
}

// ---------- поисковики ----------
async function serpapi(http, q, key) {
  const j = await http.get('https://serpapi.com/search.json', { params: { engine: 'google', q, hl: 'ru', gl: 'kz', num: 20, api_key: key }, json: true, robots: false });
  return (j?.organic_results || []).map(r => ({ url: cleanProfileUrl(r.link), title: r.title || '', snippet: r.snippet || '' }));
}
async function brave(http, q, key) {
  const j = await http.get('https://api.search.brave.com/res/v1/web/search', { params: { q, count: 20 }, headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, json: true, robots: false });
  return (j?.web?.results || []).map(r => ({ url: cleanProfileUrl(r.url), title: r.title || '', snippet: r.description || '' }));
}
async function cse(http, q, key, cx) {
  const j = await http.get('https://www.googleapis.com/customsearch/v1', { params: { key, cx, q, num: 10 }, json: true, robots: false });
  return (j?.items || []).map(r => ({ url: cleanProfileUrl(r.link), title: r.title || '', snippet: r.snippet || '' }));
}
const FREE = [
  { name: 'google', url: 'https://www.google.com/search', params: q => ({ q, gbv: 1, num: 20, hl: 'ru' }) },
  { name: 'bing', url: 'https://www.bing.com/search', params: q => ({ q, format: 'rss', count: 30 }) },
  { name: 'ddg', url: 'https://lite.duckduckgo.com/lite/', params: q => ({ q }) },
  { name: 'mojeek', url: 'https://www.mojeek.com/search', params: q => ({ q }) },
  { name: 'yandex', url: 'https://yandex.kz/search/', params: q => ({ text: q }) },
  { name: 'searx', url: 'https://searx.be/search', params: q => ({ q }) },
  { name: 'searx', url: 'https://baresearch.org/search', params: q => ({ q }) },
];
// Бесплатный резерв: DuckDuckGo через публичный прокси r.jina.ai (обходит капчу и блокировки IP).
function parseJinaMarkdown(md) {
  const out = [], lines = String(md || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#{2,3}\s*\[([^\]]+)\]\(([^)]+)\)/);
    if (!m) continue;
    let url = resolveUrl(m[2], 'https://duckduckgo.com/');
    let snip = '';
    for (let j = i + 1; j < Math.min(lines.length, i + 14); j++) {
      if (/^#{2,3}\s+\[/.test(lines[j])) break;
      const t = decode(lines[j].replace(/!\[.*?\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '')).trim();
      if (t.length > snip.length) snip = t;
    }
    out.push({ url: cleanProfileUrl(url), title: decode(m[1]).trim(), snippet: snip.slice(0, 400) });
  }
  return out;
}
async function jinaDdg(http, q, timeout = 20000) {
  const target = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q);
  try {
    const md = await http.get('https://r.jina.ai/' + target, { robots: false, timeout: Math.max(timeout, 25000), headers: { Accept: 'text/plain' } });
    if (!md || !String(md).includes('Markdown Content')) return [];
    return parseJinaMarkdown(md);
  } catch { return []; }
}

async function searchWeb(http, q, { keys = {}, timeout = 10000 } = {}) {
  if (keys.serpapi) { try { const r = await serpapi(http, q, keys.serpapi); if (r) return { engine: 'serpapi', results: r }; } catch { /* дальше */ } }
  if (keys.brave) { try { const r = await brave(http, q, keys.brave); if (r) return { engine: 'brave', results: r }; } catch { /* дальше */ } }
  if (keys.cseKey && keys.cseCx) { try { const r = await cse(http, q, keys.cseKey, keys.cseCx); if (r) return { engine: 'cse', results: r }; } catch { /* дальше */ } }
  let best = { engine: '', results: [] };
  for (const e of FREE) {
    let body;
    try {
      body = await http.get(e.url, { params: e.params(q), headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/rss+xml' }, robots: false, timeout });
    } catch { continue; }
    if (!body) continue;
    const results = e.name === 'bing' ? parseRss(body) : extractResults(body, e.url);
    const good = results.filter(r => /linkedin\.com\/in\//i.test(r.url) && r.title && r.title.length > 5).length;
    if (good >= 1) return { engine: e.name, results };
    if (good && !best.results.length) best = { engine: e.name, results };
  }
  // если бесплатные движки дали только адреса без должностей — идём через Jina+DuckDuckGo
  const jr = await jinaDdg(http, q, timeout);
  const jgood = jr.filter(r => /linkedin\.com\/in\//i.test(r.url) && r.title).length;
  if (jgood) return { engine: 'jina-ddg', results: jr };
  return best.results.length ? best : { engine: '', results: jr };
}

// ---------- запросы ----------
function domainOf(site) { return String(site || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]; }
function buildQueries(c) {
  const name = String(c.name || '').replace(/[«»"]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) return [];
  const out = [
    { kind: 'marketing', q: `site:linkedin.com/in "${name}" (маркетинг OR marketing OR CMO OR "бренд-менеджер")` },
    { kind: 'other', q: `site:linkedin.com/in "${name}" (директор OR CEO OR основатель OR founder OR PR)` },
  ];
  const dom = domainOf(c.website);
  if (dom) out.push({ kind: 'domain', q: `site:linkedin.com/in "${dom}"` });
  out.push({ kind: 'company', q: `site:linkedin.com/company "${name}"` });
  // запасные запросы без операторов: бесплатные поисковики часто ломаются на site: и кавычках
  const city = c.city ? ' ' + c.city : '';
  out.push({ kind: 'loose-marketing', q: `${name}${city} директор по маркетингу маркетолог linkedin.com/in` });
  out.push({ kind: 'loose-ceo', q: `${name}${city} генеральный директор основатель linkedin.com/in` });
  return out;
}
// имя из адреса профиля: /in/timur-malikov → Тимур Маликов (латиницей, как в профиле)
function nameFromSlug(url) {
  let slug = '';
  try { slug = new URL(url).pathname.replace(/^\/in\//i, '').replace(/\/+$/, ''); } catch { return ''; }
  slug = slug.replace(/\/(ru|en|kk)$/i, '');
  const parts = slug.split('-').filter(x => /^[a-z]{2,}$/i.test(x) && !/^\d+$/.test(x));
  while (parts.length > 1 && /^(id|profile|user)/i.test(parts[parts.length - 1])) parts.pop();
  if (parts.length < 2 || parts.length > 3) return '';
  return parts.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}
// должность из описания, если в заголовке её нет
const POS_PHRASE = /(директор[^,.;|]{0,40}|руководитель[^,.;|]{0,40}|менеджер[^,.;|]{0,40}|маркетолог|начальник[^,.;|]{0,30}|коммерческий директор|основатель|владелец|CEO|CMO|PR[^,.;|]{0,25}|founder|owner|marketing manager|marketing director|head of marketing)/i;
function positionFromSnippet(s) {
  const m = String(s || '').match(POS_PHRASE);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}
function parseProfileResult(r, c, kind = '') {
  let head = parseTitle(r.title);
  if (!head) {
    const nm = nameFromSlug(r.url);
    const pos = positionFromSnippet(r.snippet);
    if (!nm) return null;
    if (!pos) {
      // из бесплатной выдачи часто приходит только адрес профиля: роль берём из запроса
      if (!kind.startsWith('loose')) return null;
      const role = kind === 'loose-marketing' ? 'marketing' : 'ceo';
      return { name: nm, position: role === 'marketing' ? 'маркетинг' : 'руководитель', role, company_hint: '',
        source: r.url, source_date: '', current: 'unclear', phone: '', email: '', whatsapp: '', telegram: '',
        linkedin: r.url, instagram: '', found_via: 'LinkedIn', confidence: 1, status: '', checked_date: '' };
    }
    head = { name: nm, position: pos, company: '' };
  }
  const text = `${r.title} ${r.snippet || ''} ${head.company}`;
  const company_match = mentionsCompany(text, c);
  if (!head.position) return null;
  let role = core.roleOf(head.position);
  if (role === 'other') return null;
  if (!TARGET.includes(role)) return null;
  if (OTHER_FUNC.test(head.position) && !OWN_FUNC.test(head.position)) return null;
  if (head.company && !company_match) return null;
  if (role === 'ceo' && OWN_FUNC.test(head.position)) role = 'marketing';
  return { name: head.name, position: head.position, role, company_hint: head.company || '',
    source: r.url, source_date: '', current: company_match ? 'likely' : 'unclear',
    phone: '', email: '', whatsapp: '', telegram: '', linkedin: r.url, instagram: '',
    found_via: 'LinkedIn', confidence: company_match ? 2 : 1, status: '', checked_date: '' };
}
// Главная: ищем профили LinkedIn по компании. Возвращает { log, people }.
async function searchProfiles(http, c, { keys = {}, maxQueries = 3, timeout = 10000, today } = {}) {
  const log = { queries: 0, engine: '', found: 0, people: 0, company_url: '', by_query: [] };
  const all = buildQueries(c);
  const strict = all.filter(x => !x.kind.startsWith('loose'));
  const loose = all.filter(x => x.kind.startsWith('loose'));
  const picked = [...strict, ...loose].filter(Boolean).slice(0, maxQueries);
  const found = new Map();
  for (const item of picked) {
    if (item.kind.startsWith('loose') && found.size) break;
    log.queries++;
    let r;
    try { r = await searchWeb(http, item.q, { keys, timeout }); } catch { continue; }
    // строгие операторы (site:, кавычки, OR) бесплатные движки часто не понимают:
    // повторяем упрощённым запросом через Jina+DuckDuckGo
    if (!r?.results?.some(x => /linkedin\.com\/in\//i.test(x.url)) && !item.kind.startsWith('loose')) {
      const cityQ = c.city ? ' ' + c.city : '';
      const looseQ = item.kind === 'marketing'
        ? `${c.name}${cityQ} директор по маркетингу linkedin.com/in`
        : `${c.name}${cityQ} генеральный директор основатель linkedin.com/in`;
      try {
        const jr = await jinaDdg(http, looseQ, timeout);
        if (jr.some(x => /linkedin\.com\/in\//i.test(x.url))) r = { engine: 'jina-ddg', results: jr };
      } catch { /* остаёмся без результата */ }
    }
    if (!r?.results?.length) continue;
    log.engine = log.engine || r.engine;
    const li = r.results.filter(x => /linkedin\.com\/(in|company)\//i.test(x.url));
    log.by_query.push({ kind: item.kind, engine: r.engine, results: li.length });
    for (const res of li) {
      const u = cleanProfileUrl(res.url);
      if (/linkedin\.com\/company\//i.test(u)) { if (!log.company_url) log.company_url = u; continue; }
      if (!found.has(u)) found.set(u, { ...res, kind: item.kind });
    }
  }
  log.found = found.size;
  const people = [];
  for (const r of found.values()) {
    const p = parseProfileResult(r, c, r.kind || '');
    if (!p) continue;
    p.source_date = today || ''; p.checked_date = today || new Date().toISOString().slice(0, 10);
    people.push(p);
  }
  log.people = people.length;
  return { log, people };
}

module.exports = { searchProfiles, searchWeb, jinaDdg, parseJinaMarkdown, nameFromSlug, positionFromSnippet, extractResults, parseRss, parseTitle, looksPersonName, mentionsCompany, companyTokens, buildQueries, parseProfileResult, _decode: decode, _stripTags: stripTags };
