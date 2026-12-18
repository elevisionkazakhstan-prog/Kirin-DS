'use strict';
// 2GIS Catalog API (без платного ключа — публичный демо-ключ): компании города, телефоны, email, сайты, адреса.
const core = require('../leads/core');
const { getSetting } = require('../db');

// публичный ключ каталога 2ГИС (сайт 2gis.kz). Можно переопределить в настройках/переменных окружения.
const PUBLIC_KEY = 'rutnpt3272';
function key() {
  return (process.env.TWO_GIS_KEY || process.env.TWOGIS_KEY || getSetting('twogis_key') || PUBLIC_KEY).trim();
}

const CITY_IDS = {
  'алматы': 67, 'астана': 68, 'нур-султан': 68, 'шымкент': 161, 'караганда': 84, 'актобе': 167,
  'тараз': 221, 'павлодар': 111, 'семей': 169, 'атырау': 168, 'костанай': 203, 'усть-каменогорск': 91,
  'кызылорда': 240, 'актау': 196, 'туркестан': 232, 'петропавловск': 170, 'уральск': 162,
  'кокшетау': 201, 'жезказган': 242, 'экибастуз': 252, 'талдыкорган': 67, 'конаев': 67, 'каскелен': 67,
  'темиртау': 84, 'рудный': 203, 'жанаозен': 196, 'балхаш': 84, 'алматинская': 67,
};
const _regionCache = new Map();

async function regionId(city) {
  const c = String(city || 'Алматы').trim().toLowerCase();
  if (_regionCache.has(c)) return _regionCache.get(c);
  // ищем область по названию города через /2.0/region/search
  try {
    const u = new URL('https://catalog.api.2gis.com/2.0/region/search');
    u.searchParams.set('q', c);
    u.searchParams.set('key', key());
    const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
    const d = await r.json().catch(() => ({}));
    const items = (d.result && d.result.items) || (d.result || []);
    const hit = (items || []).find(x => String(x.name || '').toLowerCase() === c) || (items || [])[0];
    if (hit && hit.id) { _regionCache.set(c, Number(hit.id)); return Number(hit.id); }
  } catch { /* */ }
  if (CITY_IDS[c]) { _regionCache.set(c, CITY_IDS[c]); return CITY_IDS[c]; }
  // последний шанс — Алматы, чтобы хоть что-то вернуть
  return CITY_IDS['алматы'];
}

function cleanName(name) {
  let n = String(name || '').replace(/\s+/g, ' ').trim();
  const parts = n.split(/\s*,\s*/);
  if (parts.length > 1 && /(стоматолог|клиник|центр|салон|красот|ресторан|кафе|компания|магазин|аптек|автосервис|агентств|отель|фитнес|банк|школ|садик|студи|сервис|групп|group|dental|clinic|beauty|fitness|hotel|restaurant|cafe|construction|строй|недвижим|юридическ|адвокат|нотариус|пекарн|кофейн|барбер|шиномонтаж|автомойк|медицинск|лаборатор|диагностическ|сеть|частн|международн|премиум|элитн)/i.test(parts.slice(1).join(' '))) {
    n = parts[0].trim();
  }
  return n;
}

function normPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  const d = digits.length === 11 && digits.startsWith('8') ? '7' + digits.slice(1) : (digits.length === 10 ? '7' + digits : digits);
  if (d.length !== 11 || !d.startsWith('7')) return '';
  return `+7 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}`;
}

function unwrap2gisUrl(c) {
  let u = c.url || '';
  const txt = String(c.text || c.value || '').trim();
  if (!/^https?:\/\//i.test(u)) {
    // value вида http://link.2gis.ru/1.2/.../?http://site.kz
    const m = String(c.value || '').match(/\?(https?:\/\/.+)$/);
    if (m) u = m[1];
    else if (/^[\w.-]+\.[a-z]{2,}/i.test(txt)) u = 'http://' + txt;
  }
  try {
    const x = new URL(u);
    if (/(t\.me|instagram\.com|facebook\.com|vk\.(com|ru)|youtube\.com|tiktok\.com|wa\.me|whatsapp|telegram\.org|play\.google|apps\.apple|jivo\.chat|max\.ru|bookify\.kz|link\.2gis\.ru|2gis\.)/i.test(x.host)) return { site: '', social: '' };
    x.search = '';
    return { site: x.origin + (x.pathname && x.pathname !== '/' ? x.pathname.replace(/\/$/, '') : ''), social: '' };
  } catch { return { site: '', social: '' }; }
}

function parseItem(it) {
  const name = cleanName(it.name || '');
  const phones = []; const emails = []; const sites = []; const socials = []; const socialHandles = [];
  for (const cg of it.contact_groups || []) {
    for (const c of cg.contacts || []) {
      const t = c.type;
      if (t === 'phone') {
        const p = normPhone(c.text || c.print_text || c.value);
        if (p && !phones.includes(p)) phones.push(p);
      } else if (t === 'email') {
        const e = String(c.value || c.text || '').toLowerCase().trim();
        if (e && e.includes('@') && !emails.includes(e)) emails.push(e);
      } else if (t === 'website') {
        const { site, social } = unwrap2gisUrl(c);
        if (site && !sites.includes(site)) sites.push(site);
        else if (social && !socials.includes(social)) socials.push(social);
      } else if (/^(instagram|facebook|tiktok|youtube|telegram|whatsapp|vkontakte|vk)$/i.test(t || '')) {
        const u = String(c.url || c.value || '').trim();
        if (/^https?:\/\//i.test(u) && !socials.includes(u)) socials.push(u);
        if (/^instagram$/i.test(t || '')) {
          const m = u.match(/instagram\.com\/([A-Za-z0-9_.]+)/i);
          if (m && !socialHandles.includes(m[1])) socialHandles.push(m[1]);
        }
      }
    }
  }
  let address = '';
  const ad = it.address;
  if (ad && Array.isArray(ad.components)) {
    address = ad.components.map(x => [x.type === 'street_number' ? x.number : x.name || x.street || x.number, x.type === 'street_number' ? (x.street || '') : ''].filter(Boolean).join(' ')).filter(Boolean).join(', ');
  } else if (ad && ad.name) address = ad.name;
  const rubric = ((it.rubrics || []).find(r => r.kind === 'primary') || (it.rubrics || [])[0] || {}).name || '';
  const city = (() => { const a = (it.adm_div || []).find(x => x.type === 'city' || x.type === 'locality'); return a ? a.name : ''; })();
  return { id: it.id, name, phones, emails, websites: sites, socials, instagram: socialHandles[0] || '', address, rubric, city };
}

// Поиск компаний/филиалов в городе. Возвращает массив {name, phones[], emails[], websites[], address, rubric}.
async function items(query, city, limit = 10) {
  const q = String(query || '').trim();
  if (!q) return [];
  const rid = await regionId(city);
  const u = new URL('https://catalog.api.2gis.com/3.0/items');
  u.searchParams.set('type', 'branch');
  u.searchParams.set('q', q);
  u.searchParams.set('region_id', String(rid));
  u.searchParams.set('page_size', String(Math.max(1, Math.min(50, limit))));
  u.searchParams.set('page', '1');
  u.searchParams.set('sort', 'relevance');
  u.searchParams.set('fields', 'items.name,items.address,items.contact_groups,items.rubrics,items.adm_div,items.point');
  u.searchParams.set('key', key());
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'elevision-sales-system/3.0', 'Accept': 'application/json' } });
    if (!r.ok) return [];
    const d = await r.json().catch(() => ({}));
    const list = ((d.result && d.result.items) || []).map(parseItem).filter(x => x.name && x.name.length >= 2);
    const seen = new Set(); const out = [];
    for (const x of list) {
      const k = x.name.toLowerCase() + '|' + (x.phones[0] || x.address || '');
      if (seen.has(k)) continue; seen.add(k); out.push(x);
    }
    return out;
  } catch { return []; }
}

// Находит нужную компанию по названию (а не ЖК/филиал с похожим словом).
async function findCompany(name, city, limit = 12) {
  const list = await items(name, city, limit);
  if (!list.length) return null;
  const norm = s => String(s || '').toLowerCase().replace(/[«»"']/g, '').replace(/\b(тоо|ао|ип|llp|jsc|group|holding|холдинг|компания)\b/g, '').replace(/[^a-zа-яё0-9]+/gi, ' ').trim();
  const qn = norm(name);
  const qw = qn.split(/\s+/).filter(w => w.length > 2);
  let best = null, bestScore = -1;
  for (const it of list) {
    const n = norm(it.name);
    let sc = 0;
    if (n === qn) sc += 100; else if (n.startsWith(qn) || n.includes(qn)) sc += 60;
    else if (qn.includes(n)) sc += 45;
    for (const w of qw) if (n.includes(w)) sc += 15;
    // предпочитаем карточки с контактами
    if (it.phones.length) sc += 4;
    if (it.emails.length) sc += 4;
    if (it.websites.length) sc += 3;
    if (sc > bestScore) { bestScore = sc; best = it; }
  }
  const need = qw.length ? 30 : 1;
  return best && bestScore >= need ? best : null;
}

module.exports = { findCompany, items, regionId, parseItem, cleanName, normPhone, key, PUBLIC_KEY };
