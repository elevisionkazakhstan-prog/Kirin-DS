'use strict';
// Рабочий email ЛПР: MX домена через DNS-over-HTTPS + шаблон адреса по ФИО.
// Правило: угаданный адрес — это гипотеза (уверенность 1), а не факт.
// Если SMTP-проверка (порт 25) приняла адрес — уверенность 2. Домен без MX → гипотезу не пишем.
const core = require('./core');

const FREE_MAIL = /^(gmail|googlemail|mail|yandex|inbox|bk|list|icloud|outlook|hotmail|live|yahoo|mail\.ru|proton|protonmail)\./i;
const TRANSLIT = { а: 'a', ә: 'a', б: 'b', в: 'v', г: 'g', ғ: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', қ: 'k', л: 'l', м: 'm', н: 'n', ң: 'n', о: 'o', ө: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ұ: 'u', ү: 'u', ф: 'f', х: 'kh', һ: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', і: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const SURNAME_RE = /(ов|ев|ёв|ин|ын|ой|ий|ая|ская|ский|цкий|енко|ук|юк|дзе|швили|оглы|улы|кызы)$/i;

function translit(s) {
  return String(s || '').toLowerCase().split('').map(ch => (ch in TRANSLIT ? TRANSLIT[ch] : ch)).join('')
    .replace(/[^a-z0-9]+/g, '').replace(/^[0-9]+/, '');
}

// домен компании: из сайта, иначе из корпоративного email (не gmail/yandex и т.п.)
function domainOf(c) {
  const fromSite = () => {
    try {
      const u = new URL(/^https?:/i.test(c.website) ? c.website : 'https://' + c.website);
      return u.host.toLowerCase().replace(/^www\./, '');
    } catch { return ''; }
  };
  const fromMail = (c.emails || []).map(e => String(e).toLowerCase().split('@')[1] || '').find(d => d && !FREE_MAIL.test(d)) || '';
  return fromMail || fromSite() || '';
}

const NOT_NAME = /^(начальник|директор|заместитель|руководитель|председатель|глава|отдел|отделение|управление|департамент|служба|группа|команда|компания|банк|центр|фонд|холдинг|корпорация|ассоциация|союз|палата|агентство|клиника|стоматология|лаборатория|аптека|ресторан|кафе|салон|магазин|сеть|страховая|инвестиционный|лучший|народный|республика|казахстан|алматы|совет|правления|актив|капитал|партнер|реклама|маркетинг|продажи|проект|сервис|технологии|система|филиал|сми|журнал|газета|премия)$/i;
// «ФИО» — два слова кириллицей с заглавной, не должность и не название организации
function looksName(name) {
  const w = String(name || '').trim().split(/\s+/);
  if (w.length < 2 || w.length > 3) return false;
  if (!w.every(x => /^[А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі-]+$/.test(x))) return false;
  return !NOT_NAME.test(w[0]) && !NOT_NAME.test(w[w.length - 1]);
}

function splitName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const [a, b] = parts;
  // фамилия обычно узнаётся по окончанию; иначе считаем, что она последняя (Имя Фамилия)
  if (SURNAME_RE.test(b)) return { first: a, last: b };
  if (SURNAME_RE.test(a)) return { first: b, last: a };
  return { first: a, last: b };
}

// варианты адреса по ФИО, от самого частого к редкому
function patterns(name) {
  const p = splitName(name); if (!p) return [];
  const f = translit(p.first), l = translit(p.last);
  if (f.length < 2 || l.length < 2) return [];
  const list = [`${f[0]}.${l}`, `${l}.${f[0]}`, `${f}.${l}`, `${l}`, `${l}${f[0]}`];
  return [...new Set(list)];
}

// если у человека в этой же компании уже есть подтверждённый адрес — берём его шаблон для остальных
function patternFromKnown(c, domain) {
  for (const p of c.people || []) {
    const e = String(p.email || '').toLowerCase();
    if (!e.endsWith('@' + domain)) continue;
    const local = e.split('@')[0], pp = splitName(p.name); if (!pp) continue;
    const f = translit(pp.first), l = translit(pp.last);
    if (local === `${f[0]}.${l}`) return who => `${who.f[0]}.${who.l}`;
    if (local === `${l}.${f[0]}`) return who => `${who.l}.${who.f[0]}`;
    if (local === `${f}.${l}`) return who => `${who.f}.${who.l}`;
    if (local === l) return who => who.l;
  }
  return null;
}

const mxCache = new Map();
async function doh(name, type, fetchImpl = globalThis.fetch) {
  for (const base of ['https://dns.google/resolve', 'https://cloudflare-dns.com/dns-query']) {
    try {
      const r = await fetchImpl(`${base}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' } });
      if (!r.ok) continue;
      const j = await r.json();
      if (j.Status === 3) return { status: 3, answers: [] }; // домена нет
      if (j.Status !== 0) continue;
      const want = type === 'MX' ? 15 : type === 'A' ? 1 : 0;
      return { status: 0, answers: (j.Answer || []).filter(a => a.type === want).map(a => a.data) };
    } catch { /* следующий DoH */ }
  }
  return { status: -1, answers: [] };
}

async function mxHosts(domain, fetchImpl) {
  if (mxCache.has(domain)) return mxCache.get(domain);
  let r = await doh(domain, 'MX', fetchImpl);
  let hosts = r.answers.map(a => String(a).split(' ').pop().replace(/\.$/, '')).filter(Boolean);
  if (!hosts.length && r.status === 0) { // нет MX — почта может ходить на A-запись
    const a = await doh(domain, 'A', fetchImpl);
    hosts = a.answers.slice(0, 1);
  }
  const res = { ok: hosts.length > 0, hosts, status: r.status };
  if (r.status === 0 || r.status === 3) mxCache.set(domain, res); // сетевые ошибки не запоминаем
  return res;
}

// SMTP-проверка адреса: подключаемся к MX по IP (порт 25), MAIL FROM → RCPT TO.
// many-firewall блокируют 25 — тогда просто возвращаем '' (без проверки).
function smtpRcpt(ip, rcpt, { timeout = 10000 } = {}) {
  const net = require('net');
  return new Promise(resolve => {
    const s = net.connect({ host: ip, port: 25 });
    let buf = '', step = 0, done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(t); try { s.destroy(); } catch { /* уже закрыт */ } resolve(v); };
    const t = setTimeout(() => finish(''), timeout);
    s.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!/^\d{3} /.test(line)) continue;
        const code = +line.slice(0, 3);
        if (step === 0 && code === 220) { s.write('EHLO lpr-check.local\r\n'); step = 1; }
        else if (step === 1 && code === 250) { s.write('MAIL FROM:<check@lpr-check.local>\r\n'); step = 2; }
        else if (step === 2 && code === 250) { s.write('RCPT TO:<' + rcpt + '>\r\n'); step = 3; }
        else if (step === 3) finish(code === 250 || code === 251 ? 'accepted' : 'rejected');
        else if (code >= 500) finish('');
      }
    });
    s.on('error', () => finish(''));
  });
}

// проверка: accepted / catch_all / rejected / '' (нет связи по 25 порту)
async function smtpCheck(email, mx, { timeout } = {}) {
  const { doh: _d } = module.exports;
  for (const host of mx.hosts.slice(0, 2)) {
    const a = await _d(host, 'A');
    const ip = a.answers[0]; if (!ip) continue;
    const v = await smtpRcpt(ip, email, { timeout });
    if (!v) continue;
    if (v !== 'accepted') return 'rejected';
    const rand = 'zz' + Math.random().toString(36).slice(2, 10) + '@' + email.split('@')[1];
    const c = await smtpRcpt(ip, rand, { timeout });
    return c === 'accepted' ? 'catch_all' : 'accepted';
  }
  return '';
}

// Главный вход: дописать людям гипотезу email, если у них нет личного контакта.
// Возвращает { domain, mx, people, guesses } и правит c.people / c.lpr_log.
async function enrich(c, { verify = false, today, fetchImpl, timeout } = {}) {
  const out = { domain: '', mx: false, guesses: 0, verified: 0 };
  const domain = domainOf(c); out.domain = domain;
  if (!domain) return out;
  const names = (c.people || []).filter(p => !p.phone && !p.email && !p.telegram && p.name && looksName(p.name));
  if (!names.length) return out;
  const mx = await mxHosts(domain, fetchImpl);
  out.mx = mx.ok;
  if (!mx.ok) return out;
  const known = patternFromKnown(c, domain);
  for (const p of names) {
    const pp = splitName(p.name); if (!pp) continue;
    const f = translit(pp.first), l = translit(pp.last);
    if (f.length < 2 || l.length < 2) continue;
    const all = (known ? [known({ f, l })] : patterns(p.name)).map(x => `${x}@${domain}`);
    if (!all.length) continue;
    p.email_guess = all[0];
    p.email_guess_all = all;
    p.email_guess_domain = domain;
    p.email_guess_via = known ? 'шаблон компании' : 'шаблон адреса';
    p.email_guess_confidence = 1;
    out.guesses++;
    if (verify) {
      const v = await smtpCheck(p.email_guess, mx, { timeout });
      p.email_guess_smtp = v;
      if (v === 'accepted') { p.email_guess_confidence = 2; out.verified++; }
    }
  }
  c.lpr_log = { ...(c.lpr_log || {}), email_domain: domain, email_mx: mx.ok, email_guesses: out.guesses, email_verified: out.verified };
  return out;
}

module.exports = { translit, domainOf, looksName, splitName, patterns, patternFromKnown, doh, mxHosts, smtpRcpt, smtpCheck, enrich, _mxCache: mxCache };
