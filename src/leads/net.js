'use strict';
// Сеть для поиска клиентов: вежливые запросы (свой User-Agent, robots.txt, пауза, кэш)
// и источники: 2GIS, Google Maps, OpenStreetMap, госреестр stat.gov.kz, вакансии hh.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const core = require('./core');

class Http {
  constructor({ userAgent, delayMs = 1000, cacheDir, cacheDays = 7, fetchImpl } = {}) {
    this.ua = userAgent || 'ElevisionSalesSystem/1.0';
    this.delay = delayMs; this.cacheMs = cacheDays * 864e5; this.cacheDir = cacheDir;
    this.fetch = fetchImpl || globalThis.fetch;
    this.last = new Map(); this.robots = new Map();
    if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });
  }
  async _wait(host) {
    const gap = Date.now() - (this.last.get(host) || 0);
    if (gap < this.delay) await new Promise(r => setTimeout(r, this.delay - gap));
    this.last.set(host, Date.now());
  }
  async _raw(url, opts = {}, timeout = 20000) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
    const full = { ...opts, signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': this.ua, 'Accept-Language': 'ru,kk;q=0.8,en;q=0.5', ...(opts.headers || {}) } };
    try {
      try { return await this.fetch(url, full); }
      catch (e) {
        // системный DNS бывает пуст — пробуем ещё раз через DNS-over-HTTPS
        if (this.fetch !== globalThis.fetch) throw e;
        return await dohFetch(url, full, timeout);
      }
    } finally { clearTimeout(t); }
  }
  // robots.txt: сайты, которые просят роботов не заходить, мы не читаем
  async allowed(url) {
    let u; try { u = new URL(url); } catch { return false; }
    const base = u.origin;
    if (!this.robots.has(base)) {
      let rules = null;
      try { const r = await this._raw(base + '/robots.txt', {}, 10000); if (r.ok) rules = parseRobots(await r.text(), this.ua); } catch { /* нет robots.txt: можно */ }
      this.robots.set(base, rules);
    }
    const rules = this.robots.get(base);
    return !rules || robotsAllow(rules, u.pathname + u.search);
  }
  _cacheFile(key) { return this.cacheDir && path.join(this.cacheDir, crypto.createHash('sha1').update(key).digest('hex') + '.json'); }
  async get(url, { params, headers, json = false, robots = true, timeout } = {}) {
    if (params) { const u = new URL(url); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v)); url = u.href; }
    const cf = this._cacheFile(url);
    if (cf && fs.existsSync(cf) && Date.now() - fs.statSync(cf).mtimeMs < this.cacheMs) { try { return JSON.parse(fs.readFileSync(cf, 'utf8')).body; } catch { /* битый кэш */ } }
    if (robots && !(await this.allowed(url))) return null;
    await this._wait(new URL(url).host);
    let body;
    try {
      const r = await this._raw(url, { headers }, timeout);
      if (!r.ok) return null;
      if (!json && !/text|html|xml/i.test(r.headers.get('content-type') || 'text/html')) return null;
      body = json ? await r.json() : (await r.text()).slice(0, 3e6);
    } catch { return null; }
    if (cf) try { fs.writeFileSync(cf, JSON.stringify({ url, body })); } catch { /* диск */ }
    return body;
  }
  async postJson(url, body, headers) {
    await this._wait(new URL(url).host);
    try { const r = await this._raw(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } }); return r.ok ? await r.json() : null; }
    catch { return null; }
  }
}


// ---------- запасной DNS (DNS-over-HTTPS) ----------
const https = require('https'), httpmod = require('http');
const dohCache = new Map();
async function dohResolve(host) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  if (dohCache.has(host)) return dohCache.get(host);
  let ip = null;
  for (const base of ['https://dns.google/resolve', 'https://cloudflare-dns.com/dns-query']) {
    try {
      const r = await fetch(`${base}?name=${encodeURIComponent(host)}&type=A`, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      const a = (j.Answer || []).find(x => x.type === 1 && /^\d/.test(x.data));
      if (a) { ip = a.data; break; }
    } catch { /* другой сервер */ }
  }
  if (ip) dohCache.set(host, ip);
  return ip;
}
function rawOnce(url, opts, timeout, ip) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), mod = u.protocol === 'https:' ? https : httpmod;
    const req = mod.request({ host: u.hostname, servername: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: opts.method || 'GET', headers: opts.headers || {},
      timeout, ...(ip ? { lookup: (h, o, cb) => o && o.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4) } : {}) }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => {
        const buf = Buffer.concat(chunks), h = res.headers;
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, url, headers: { get: k => h[String(k).toLowerCase()] || null },
          text: async () => buf.toString('utf8'), json: async () => JSON.parse(buf.toString('utf8')) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
async function dohFetch(url, opts, timeout, depth = 0) {
  const u = new URL(url); const ip = await dohResolve(u.hostname);
  if (!ip) throw new Error('DNS: не удалось найти адрес ' + u.hostname);
  const r = await rawOnce(url, { ...opts, signal: undefined }, timeout, ip);
  if (r.status >= 300 && r.status < 400 && r.headers.get('location') && depth < 5) {
    return dohFetch(new URL(r.headers.get('location'), url).href, { ...opts, method: 'GET', body: undefined }, timeout, depth + 1);
  }
  return r;
}

function parseRobots(text, ua) {
  const token = ua.split('/')[0].toLowerCase();
  const groups = []; let cur = null, lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const [k, ...rest] = line.split(':'); const key = k.trim().toLowerCase(), val = rest.join(':').trim();
    if (key === 'user-agent') { if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: val });
  }
  const mine = groups.find(g => g.agents.some(a => a !== '*' && token.includes(a))) || groups.find(g => g.agents.includes('*'));
  return mine ? mine.rules.filter(r => r.path) : [];
}
function robotsAllow(rules, p) {
  let best = null;
  for (const r of rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(p) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

// ---------- источники компаний ----------
const CITY_SLUG = { 'Алматы': 'almaty', 'Астана': 'astana', 'Шымкент': 'shymkent' };

async function from2gis(http, key, query, city, cfg, limit) {
  if (!key) return [];
  const out = [];
  for (let page = 1; out.length < limit && page <= 5; page++) {
    const data = await http.get('https://catalog.api.2gis.com/3.0/items', { json: true, robots: false, params: {
      q: `${query} ${city}`, key, page, page_size: 10, type: 'branch', point: `${cfg.lon},${cfg.lat}`, radius: Math.min(cfg.radius_m || 20000, 40000),
      fields: 'items.contact_groups,items.address,items.org,items.rubrics,items.reviews,items.links' } });
    if (data?.meta?.code && data.meta.code !== 200 && data.meta.code !== 404) throw new Error('2GIS: ' + (data.meta.error?.message || 'ошибка ключа ' + data.meta.code));
    const items = data?.result?.items || [];
    if (!items.length) break;
    for (const it of items) {
      const c = core.newCompany(it.org?.name || it.name, city);
      c.address = it.address_name || '';
      c.units = Number(it.org?.branch_count) || 0;
      c.provider_ids['2gis'] = it.id;
      const src = `https://2gis.kz/${CITY_SLUG[city] || 'almaty'}/firm/${String(it.id || '').split('_')[0]}`;
      core.addSource(c, src);
      c.rating = it.reviews?.general_rating ?? null; c.reviews = it.reviews?.general_review_count ?? null;
      for (const g of it.contact_groups || []) for (const ct of g.contacts || []) {
        const v = ct.value || ct.url || '';
        if (ct.type === 'phone') core.addPhone(c, core.makePhone(v, ct.comment || '2GIS', src));
        else if (ct.type === 'whatsapp') { core.addPhone(c, core.makePhone(v, 'WhatsApp', src, true)); c.whatsapp_links.push(ct.url || v); }
        else if (ct.type === 'email' && !c.emails.includes(v)) c.emails.push(v);
        else if (ct.type === 'website' && !c.website) c.website = ct.text || v;
        else if (ct.type === 'instagram' && !c.instagram) c.instagram = v;
      }
      if (c.units > 1) c.signals.push({ kind: 'branches', text: `${c.units} филиалов в 2GIS`, source: src });
      out.push(c);
    }
  }
  return out.slice(0, limit);
}

async function fromGoogle(http, key, query, city, cfg, limit) {
  if (!key) return [];
  const headers = { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': ['places.id', 'places.displayName', 'places.formattedAddress', 'places.internationalPhoneNumber',
    'places.websiteUri', 'places.rating', 'places.userRatingCount', 'places.businessStatus', 'places.googleMapsUri', 'nextPageToken'].join(',') };
  const body = { textQuery: `${query} ${city}`, languageCode: 'ru', regionCode: 'KZ', pageSize: 20,
    locationBias: { circle: { center: { latitude: cfg.lat, longitude: cfg.lon }, radius: Math.min(cfg.radius_m || 20000, 50000) } } };
  const out = [];
  for (let i = 0; i < 3; i++) {
    const data = await http.postJson('https://places.googleapis.com/v1/places:searchText', body, headers);
    for (const p of data?.places || []) {
      if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue;
      const c = core.newCompany(p.displayName?.text, city);
      c.address = p.formattedAddress || ''; c.website = p.websiteUri || ''; c.rating = p.rating ?? null; c.reviews = p.userRatingCount ?? null;
      c.provider_ids.google = p.id; core.addSource(c, p.googleMapsUri);
      core.addPhone(c, core.makePhone(p.internationalPhoneNumber, 'Google Maps', p.googleMapsUri));
      out.push(c);
    }
    if (!data?.nextPageToken || out.length >= limit) break;
    body.pageToken = data.nextPageToken;
  }
  return out.slice(0, limit);
}

const OSM_MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function fromOsm(http, tags, city, cfg, limit) {
  if (!tags?.length) return [];
  const around = `(around:${cfg.radius_m || 20000},${cfg.lat},${cfg.lon})`;
  const q = `[out:json][timeout:60];(${tags.map(t => `nwr[${t}]${around};`).join('')});out center tags ${Math.max(limit * 6, 30)};`;
  let data = null;
  for (const host of OSM_MIRRORS) {
    data = await http.get(host, { params: { data: q }, json: true, robots: false, timeout: 70000 }).catch(() => null);
    if (data?.elements) break;
  }
  const out = [];
  for (const el of data?.elements || []) {
    const t = el.tags || {}; if (!t.name) continue;
    const c = core.newCompany(t.name, city);
    c.website = t.website || t['contact:website'] || '';
    c.address = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
    const src = `https://www.openstreetmap.org/${el.type}/${el.id}`; core.addSource(c, src);
    for (const k of ['phone', 'contact:phone', 'contact:mobile', 'contact:whatsapp'])
      for (const raw of String(t[k] || '').split(';')) core.addPhone(c, core.makePhone(raw, 'OSM', src, k.endsWith('whatsapp')));
    if (t.email) c.emails.push(t.email);
    c.instagram = t['contact:instagram'] || '';
    out.push(c);
  }
  // сначала компании, у которых есть сайт или телефон: по ним можно найти контакты
  const w = c => (c.website ? 2 : 0) + (c.phones.length ? 1 : 0);
  out.sort((a, b) => w(b) - w(a));
  return out.slice(0, limit);
}

// Свой список: JSON {companies:[...]} (как в примере) или строки «название; сайт; телефон»
function fromItems(items, city) {
  return (items || []).filter(it => it && it.name).map(it => {
    const c = core.newCompany(it.name, city);
    Object.assign(c, { legal_name: it.legal_name || '', bin: it.bin || '', website: it.website || '', address: it.address || '', instagram: it.instagram || '' });
    for (let x of it.phones || []) {
      if (typeof x === 'string') x = { number: x, label: '' };
      core.addPhone(c, core.makePhone(x.number, x.label || '', x.source || '', /whatsapp/i.test(x.label || '')));
    }
    c.emails = [...(it.emails || [])];
    for (const w of it.whatsapp || []) { if (/^http/.test(w)) c.whatsapp_links.push(w); else core.addPhone(c, core.makePhone(w, 'WhatsApp', '', true)); }
    c.dept_contacts = [...(it.dept_contacts || [])];
    c.units = Number(it.units) || 0;
    for (const s of it.ad_signals || []) c.signals.push({ kind: s.kind || 'ads_seen', text: s.signal || s.text || '', source: s.source || '' });
    for (const p of it.named_people || []) c.people.push({ name: p.name || '', position: p.position || '', role: p.role || '', source: p.source || '', source_date: p.source_date || '',
      current: p.still_current || 'likely', phone: p.phone || '', email: p.email || '', linkedin: p.linkedin || '', telegram: p.telegram || '', instagram: p.instagram || '' });
    if (it.premium) c.premium = true;
    if (it.employees) c.employees = it.employees;
    c.notes = [...(it.notes || [])];
    for (const s of it.sources || []) core.addSource(c, s);
    return c;
  });
}
function parseListText(text) {
  const t = String(text || '').trim(); if (!t) return [];
  if (t.startsWith('{') || t.startsWith('[')) { const j = JSON.parse(t); return Array.isArray(j) ? j : j.companies || []; }
  return t.split(/\r?\n/).map(l => l.split(/\t|;|,(?=\s*(?:https?:|www\.|\+?[78]\s?\(?\d))/).map(x => x.trim())).filter(r => r[0] && !/^(компания|название|name)$/i.test(r[0]))
    .map(r => ({ name: r[0], website: r.find(x => /^(https?:|www\.)|\.[a-z]{2,}(\/|$)/i.test(x) && !/@/.test(x)) || '', phones: r.slice(1).filter(x => core.normalize(x)?.startsWith('+7')) }));
}

// ---------- госреестр и сигналы ----------
const STAT_URL = 'https://old.stat.gov.kz/api/juridical/counter/api/';
function parseSize(krp) {
  if (!krp) return null;
  const nums = (krp.match(/\d+/g) || []).map(Number);
  if (nums.length >= 2) { const [lo, hi] = nums.slice(-2); return [krp.includes('>') ? lo + 1 : lo, hi]; }
  if (nums.length === 1) { const n = nums[0]; return /<|до/.test(krp) ? [1, n] : [n + 1, n * 5]; }
  return null;
}
async function enrichRegistry(http, c) {
  if (!/^\d{12}$/.test(c.bin || '')) return;
  const data = await http.get(STAT_URL, { params: { bin: c.bin, lang: 'ru' }, json: true, robots: false });
  const o = data?.success ? data.obj : null; if (!o) return;
  c.legal_name = c.legal_name || o.name || ''; c.director = o.fio || ''; c.oked = o.okedName || ''; c.employees = parseSize(o.krpName || '');
  core.addSource(c, `${STAT_URL}?bin=${c.bin}&lang=ru`);
}
const MARKETING_WORDS = ['маркет', 'marketing', 'smm', 'таргет', 'бренд', 'brand', 'pr', 'контент', 'digital', 'реклам'];
async function hhSignals(http, c, area) {
  if (!area) return;
  const headers = { 'HH-User-Agent': http.ua };
  const emp = await http.get('https://api.hh.ru/employers', { params: { text: c.name, area, only_with_vacancies: 'true' }, headers, json: true, robots: false });
  const m = (emp?.items || []).find(e => (e.name || '').toLowerCase().includes(c.name.toLowerCase()));
  if (!m) return;
  const vac = await http.get('https://api.hh.ru/vacancies', { params: { employer_id: m.id, per_page: 100 }, headers, json: true, robots: false });
  const vs = vac?.items || [], mk = vs.map(v => v.name || '').filter(n => MARKETING_WORDS.some(w => n.toLowerCase().includes(w)));
  const url = m.alternate_url || `https://hh.kz/employer/${m.id}`;
  if (vs.length) c.signals.push({ kind: 'hiring', text: `${vs.length} открытых вакансий на hh`, source: url });
  if (mk.length) c.signals.push({ kind: 'hiring_marketing', text: 'ищут: ' + mk.slice(0, 3).join(', '), source: url });
}
async function profileSite(http, c, maxPages = 3) {
  if (!c.website) return;
  const url = /^https?:/.test(c.website) ? c.website : 'https://' + c.website;
  const html = await http.get(url, { timeout: 9000 });
  if (!html) { c.notes.push('сайт не открылся или закрыт для роботов'); return; }
  core.addSource(c, url);
  const links = core.parsePage(html, url, c);
  for (const l of links.slice(0, Math.max(0, maxPages - 1))) {
    const page = await http.get(l, { timeout: 7000 });
    if (page) { core.addSource(c, l); core.parsePage(page, l, c); }
  }
}

module.exports = { Http, parseRobots, robotsAllow, from2gis, fromGoogle, fromOsm, fromItems, parseListText, parseSize, enrichRegistry, hhSignals, profileSite };
