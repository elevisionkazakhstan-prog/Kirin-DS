'use strict';
// Ядро поиска ЛПР: телефоны, разбор сайта, люди и роли, бюджет, оценка A/B/C.
// Здесь нет сети: всё детерминированно, поэтому легко проверяется тестами.
// Собираем только то, что компании и люди сами опубликовали в рабочих целях.

// ---------- телефоны Казахстана ----------
const MOBILE_CODES = new Set(['700', '701', '702', '705', '706', '707', '708', '747', '771', '775', '776', '777', '778']);
const PHONE_RE = /(?:(?:\+?7|8)[\s\-()]*\d{3}[\s\-)]*\d{3}[\s-]*\d{2}[\s-]*\d{2})/g;

function normalize(raw) {
  if (!raw) return null;
  let d = String(raw).replace(/\D/g, '');
  if (d.length >= 3 && d.length <= 5) return d; // короткий номер колл-центра
  if (d.length === 10) d = '7' + d;
  if (d.length === 11 && '78'.includes(d[0])) return '+7' + d.slice(1);
  if (d.length === 12 && d[0] === '7' && '78'.includes(d[1])) return '+7' + d.slice(2); // 7 + 8XX XXX XX XX
  return null;
}
function kindOf(n) {
  if (!n.startsWith('+7')) return /^\d+$/.test(n) ? 'short' : 'unknown';
  const code = n.slice(2, 5);
  if (code === '800') return 'tollfree';
  if (MOBILE_CODES.has(code)) return 'mobile';
  if (n[2] === '7') return 'landline';
  return 'unknown';
}
function makePhone(raw, label = '', source = '', whatsapp = false) {
  const number = normalize(raw);
  if (!number) return null;
  const kind = kindOf(number);
  return { number, kind, label, source, whatsapp: whatsapp || kind === 'mobile' };
}
function findPhones(text) {
  const out = [];
  for (const m of String(text || '').matchAll(PHONE_RE)) {
    const n = normalize(m[0]);
    if (n && n.startsWith('+7') && !out.includes(n)) out.push(n);
  }
  return out;
}
function pretty(n) {
  if (n && n.startsWith('+7') && n.length === 12) { const d = n.slice(2); return `+7 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8, 10)}`; }
  return n || '';
}
const PHONE_KIND = { mobile: 'мобильный', landline: 'городской', tollfree: 'бесплатный 800', short: 'короткий', unknown: 'другой' };

// ---------- компания ----------
function newCompany(name, city = '') {
  return { name: String(name || '').trim(), city, niche: '', legal_name: '', bin: '', website: '', address: '', phones: [], emails: [], whatsapp_links: [],
    instagram: '', units: 0, employees: null, director: '', oked: '', people: [], dept_contacts: [], signals: [], sources: [], provider_ids: {},
    rating: null, reviews: null, premium: false, excluded: '', budget: {}, score: 0, grade: '', notes: [] };
}
function addPhone(c, p) {
  if (!p) return;
  const ex = c.phones.find(x => x.number === p.number);
  if (!ex) return c.phones.push(p);
  if (p.label && !ex.label.includes(p.label)) ex.label = [ex.label, p.label].filter(Boolean).join('; ');
  ex.whatsapp = ex.whatsapp || p.whatsapp;
}
function addSource(c, url) { if (url && !c.sources.includes(url)) c.sources.push(url); }

// ---------- роли ----------
const ROLES = [
  ['procurement', /закуп|снабжен|procurement|purchas|тендер|supply/i],
  ['finance', /финанс|cfo|finance|экономик|главный бухгалтер/i],
  ['marketer', /маркетолог|smm|таргет|интернет-маркет|контент|marketer|специалист по маркетингу|менеджер по маркетингу/i],
  ['marketing', /маркетинг|marketing|cmo|бренд|brand|реклам|advertis|медиа|digital/i],
  ['pr', /pr\b|пиар|коммуникац|communications|пресс/i],
  ['commercial', /коммерческ|продаж|sales|commercial|развити[яю] бизнеса|business development/i],
  ['owner', /основател|учредител|владел|совладел|founder|owner|акционер|председател|президент/i],
  ['ceo', /генеральн|ceo|управляющ|директор|главный врач|руководител/i],
];
const ROLE_LABELS = {
  owner: 'Собственник', ceo: 'Генеральный директор', marketing: 'Директор по маркетингу / бренду', marketer: 'Маркетолог / реклама',
  pr: 'PR и коммуникации', commercial: 'Коммерческий директор / продажи', procurement: 'Директор по закупкам', finance: 'Финансовый директор', other: 'Другое',
};
const KEY_ROLES = ['owner', 'ceo', 'marketing', 'marketer', 'pr', 'commercial', 'procurement', 'finance'];
const MAIN_ORDER = { marketing: 0, marketer: 1, pr: 2, commercial: 3, ceo: 4, owner: 5 };
const CURRENT = { likely: 'вероятно на месте', unclear: 'проверить', left: 'ушёл' };
const SEARCH_WORDS = { owner: 'владелец основатель', ceo: 'генеральный директор', marketing: 'директор по маркетингу', marketer: 'маркетолог',
  pr: 'PR директор', commercial: 'коммерческий директор', procurement: 'директор по закупкам', finance: 'финансовый директор' };

function roleOf(position) {
  const low = String(position || '').toLowerCase();
  for (const [role, re] of ROLES) if (re.test(low)) return role;
  return 'other';
}

// ---------- разбор сайта (только опубликованное компанией) ----------
const LINK_WORDS = ['контакт', 'contact', 'байланыс', 'о компании', 'о нас', 'about', 'команда', 'team', 'руководств', 'management', 'біз туралы', 'компания', 'партнер', 'реклам', 'пресс'];
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const BIN_RE = /(?:БИН|BIN|БСН|ИИН\/БИН)[^\d]{0,15}(\d{12})/;
const NAME_RU = '[А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]+(?:-[А-ЯЁ][а-яё]+)?';
const NAME_EN = '[A-Z][a-z]+';
const NAME_RE = new RegExp(`(?<!\\p{L})(${NAME_RU}\\s+${NAME_RU}(?:\\s+${NAME_RU})?|${NAME_EN}\\s+${NAME_EN})(?!\\p{L})`, 'u');
const NOT_NAMES = new Set(['Отдел Продаж', 'Главный Офис', 'Наши Контакты', 'Все Права', 'Алматы Казахстан', 'Республика Казахстан', 'Политика Конфиденциальности']);
const AD_TAGS = [
  ['Meta Pixel (реклама в Instagram/Facebook)', /connect\.facebook\.net|fbq\(/],
  ['Google Ads тег', /AW-\d{6,}|googleadservices/],
  ['TikTok Pixel', /analytics\.tiktok\.com|ttq\.load/],
  ['Яндекс.Метрика', /mc\.yandex\.ru|ym\(\d+/],
  ['Google Tag Manager', /googletagmanager\.com\/gtm/],
  ['VK/myTarget пиксель', /top-fwz1\.mail\.ru|vk\.com\/rtrg/],
];
const ROLE_ANY = new RegExp(ROLES.map(([, re]) => re.source).join('|'), 'i');

function decode(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
}
function htmlText(html) {
  return decode(String(html || '')
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|td|th|section|article|header|footer|span|a)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
function anchors(html) {
  const out = [];
  for (const m of String(html || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = (m[1].match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (href) out.push({ href: decode(href.trim()), text: htmlText(m[2]).replace(/\n/g, ' ') });
  }
  return out;
}

function peopleFromText(text, url) {
  const people = [];
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  lines.forEach((ln, i) => {
    if (ln.length > 120 || !ROLE_ANY.test(ln)) return;
    const win = [ln, ...[i - 1, i + 1].filter(j => j >= 0 && j < lines.length && lines[j].length < 60).map(j => lines[j])];
    for (const w of win) {
      const m = w.match(NAME_RE);
      if (!m || NOT_NAMES.has(m[1])) continue;
      const name = m[1];
      const position = (ln.includes(name) ? ln.replace(name, '') : ln).replace(/^[\s,—–\-:|]+|[\s,—–\-:|]+$/g, '');
      if (position.length < 3 || roleOf(position) === 'other') continue;
      if (people.some(p => p.name === name)) break;
      people.push({ name, position: position.slice(0, 80), role: roleOf(position), source: url, source_date: '', current: 'likely', phone: '', email: '', linkedin: '', telegram: '', instagram: '' });
      break;
    }
  });
  return people;
}

// Достаёт контакты со страницы в компанию. Возвращает ссылки на «Контакты / О нас / Команда» того же сайта.
function parsePage(html, url, c) {
  for (const a of anchors(html)) {
    const low = a.href.toLowerCase();
    if (low.startsWith('tel:')) addPhone(c, makePhone(a.href.slice(4), (a.text || 'сайт').slice(0, 40), url));
    else if (low.startsWith('mailto:')) { const e = a.href.slice(7).split('?')[0]; if (e && !c.emails.includes(e)) c.emails.push(e); }
    else if (low.includes('wa.me/') || low.includes('api.whatsapp.com')) {
      const digits = low.includes('wa.me/') ? a.href.split('wa.me/').pop().split('?')[0].replace(/\D/g, '') : ((a.href.match(/phone=(\d+)/) || [])[1] || '');
      addPhone(c, makePhone(digits, 'WhatsApp', url, true));
      if (!c.whatsapp_links.includes(a.href)) c.whatsapp_links.push(a.href);
    } else if (low.includes('instagram.com/') && !c.instagram) {
      try { const h = new URL(a.href, url).pathname.split('/').filter(Boolean)[0]; if (h && !['p', 'reel', 'explore'].includes(h)) c.instagram = h; } catch { /* битая ссылка */ }
    }
  }
  const text = htmlText(html);
  for (const n of findPhones(text)) addPhone(c, makePhone(n, 'сайт', url));
  for (let e of text.match(EMAIL_RE) || []) { e = e.replace(/\.+$/, ''); if (!c.emails.includes(e) && !/\.(png|jpe?g|webp|svg|gif)$/i.test(e)) c.emails.push(e); }
  const b = text.match(BIN_RE); if (b && !c.bin) c.bin = b[1];
  for (const p of peopleFromText(text, url)) if (!c.people.some(x => x.name === p.name)) c.people.push(p);
  for (const [label, re] of AD_TAGS) if (re.test(html) && !c.signals.some(s => s.text === label)) c.signals.push({ kind: 'ads_pixel', text: label, source: url });
  const links = []; let base;
  try { base = new URL(url).host; } catch { return links; }
  for (const a of anchors(html)) {
    const t = (a.text + ' ' + a.href).toLowerCase();
    if (!LINK_WORDS.some(w => t.includes(w))) continue;
    let full; try { full = new URL(a.href, url); } catch { continue; }
    full.hash = '';
    if (full.host === base && /^https?:$/.test(full.protocol) && !links.includes(full.href) && full.href.replace(/\/$/, '') !== url.replace(/\/$/, '')) links.push(full.href);
  }
  return links;
}

// ---------- премиум, бюджет, оценка ----------
function markPremium(c, words) {
  const hay = [c.name, c.address, c.signals.map(s => s.text).join(' '), c.notes.join(' ')].join(' ').toLowerCase();
  if (c.premium || (words || []).some(w => hay.includes(w.toLowerCase()))) {
    c.premium = true;
    if (!c.signals.some(s => s.kind === 'premium')) c.signals.push({ kind: 'premium', text: 'премиальный сегмент', source: '' });
  }
}
const level = hi => hi >= 200 ? 'очень высокий' : hi >= 50 ? 'высокий' : hi >= 10 ? 'средний' : 'низкий';
const pctS = x => Math.round(x * 1000) / 10 + '%';
function estimateBudget(c, niche) {
  let lo = null, hi = null; const how = [];
  if (c.employees) {
    const [eLo, eHi] = c.employees, [rLo, rHi] = niche.revenue_per_employee_mln, [aLo, aHi] = niche.ad_share;
    lo = eLo * rLo * aLo; hi = eHi * rHi * aHi;
    how.push(`${eLo}-${eHi} сотрудников × ${rLo}-${rHi} млн ₸ выручки на человека × ${pctS(aLo)}-${pctS(aHi)} на рекламу`);
  }
  if (c.units) {
    const [uLo, uHi] = niche.per_unit_budget_mln;
    how.push(`${unitsText(c.units, niche.unit_name)} × ${uLo}-${uHi} млн ₸`);
    lo = lo === null ? c.units * uLo : Math.max(lo, c.units * uLo);
    hi = hi === null ? c.units * uHi : Math.max(hi, c.units * uHi);
  }
  if (lo === null) return { low_mln: null, high_mln: null, level: 'нет данных', how: 'нет размера компании и числа филиалов или проектов' };
  let k = 1;
  if (c.signals.some(s => ['ads_pixel', 'ads_seen', 'hiring_marketing'].includes(s.kind))) { k *= 1.2; how.push('×1.2 есть признаки активной рекламы'); }
  if (c.premium) { k *= 1.2; how.push('×1.2 премиум'); }
  lo = Math.round(lo * k * 10) / 10; hi = Math.round(hi * k * 10) / 10;
  return { low_mln: lo, high_mln: hi, level: level(hi), how: how.join('; ') };
}

const UNIT_FORMS = {
  'проект в продаже': ['проект в продаже', 'проекта в продаже', 'проектов в продаже'], 'филиал': ['филиал', 'филиала', 'филиалов'],
  'дилерский центр': ['дилерский центр', 'дилерских центра', 'дилерских центров'], 'отделение': ['отделение', 'отделения', 'отделений'],
  'магазин': ['магазин', 'магазина', 'магазинов'], 'заведение': ['заведение', 'заведения', 'заведений'], 'салон': ['салон', 'салона', 'салонов'],
};
function plural(n, forms) { const a = n % 100, b = n % 10; return a > 10 && a < 20 ? forms[2] : b === 1 ? forms[0] : b >= 2 && b <= 4 ? forms[1] : forms[2]; }
function unitsText(n, unit) { const f = UNIT_FORMS[unit] || [unit, unit, unit]; return `${n} ${plural(n, f)}`; }

function contactQuality(c) {
  const live = c.people.filter(p => p.current !== 'left');
  if (live.some(p => p.phone)) return 'мобильный ЛПР';
  const named = live.some(p => ['marketing', 'marketer', 'pr', 'commercial'].includes(p.role));
  const dept = c.dept_contacts.some(d => ['marketing', 'pr'].includes(d.dept) && d.value);
  if (named && dept) return 'именной ЛПР и контакт отдела';
  if (named) return 'именной ЛПР без телефона';
  if (dept) return 'контакт отдела маркетинга/PR';
  if (c.phones.some(p => p.kind === 'mobile')) return 'мобильный компании';
  if (c.phones.length) return 'только стационарный';
  return 'нет телефона';
}
function score(c, niche, w) {
  let s = w.segment_priority[String(niche.priority || 3)] || 0;
  s += w.budget_level[c.budget.level || 'нет данных'] || 0;
  if (c.premium) s += w.premium;
  const ad = c.signals.filter(x => ['ads_pixel', 'ads_seen', 'hiring_marketing', 'press'].includes(x.kind)).length;
  s += Math.min(ad * w.ad_activity_per_signal, w.ad_activity_max);
  const cq = contactQuality(c);
  s += w.contact[cq] || 0;
  if (cq.startsWith('именной ЛПР') && c.phones.some(p => p.kind === 'mobile')) s += 6;
  c.score = Math.min(Math.round(s), 100);
  c.grade = s >= w.grade_a ? 'A' : s >= w.grade_b ? 'B' : 'C';
  if (c.grade === 'A' && !c.phones.length && !c.people.some(p => p.phone)) {
    c.grade = 'B';
    if (!c.notes.includes('нет телефона: найти контакт')) c.notes.push('нет телефона: найти контакт');
  }
  c.contact_quality = cq;
}

// ---------- ЛПР: главный, восемь ролей, маршрут ----------
function searchLinks(c, role) {
  const w = SEARCH_WORDS[role] || role, q = encodeURIComponent;
  return {
    LinkedIn: `https://www.linkedin.com/search/results/people/?keywords=${q(`${w} ${c.name}`)}`,
    Google: `https://www.google.com/search?q=${q(`site:linkedin.com/in ${c.name} ${w}`)}`,
    'Пресса': `https://www.google.com/search?q=${q(`${c.name} ${w} ${c.city || 'Алматы'} интервью`)}`,
    'hh.kz': `https://hh.kz/search/vacancy?text=${q(`${w} ${c.name}`)}`,
  };
}
function adLibraryLinks(c) {
  const q = encodeURIComponent(c.name);
  let domain = '';
  try { if (c.website) domain = new URL(c.website.includes('://') ? c.website : 'https://' + c.website).host; } catch { /* */ }
  return {
    meta: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=KZ&q=${q}&search_type=keyword_unordered`,
    google: domain ? `https://adstransparency.google.com/?region=KZ&domain=${domain}` : `https://adstransparency.google.com/?region=KZ&q=${q}`,
  };
}
function livePeople(c) {
  const people = c.people.map(p => ({ ...p }));
  if (c.director && !people.some(p => p.name.toLowerCase().includes(c.director.toLowerCase()) || c.director.toLowerCase().includes(p.name.toLowerCase()))) {
    const title = c.director.toLowerCase().replace(/(^|[\s-])\p{L}/gu, m => m.toUpperCase());
    people.push({ name: title, position: 'руководитель по госреестру', role: 'ceo', source: 'stat.gov.kz', source_date: '', current: 'likely', phone: '', email: '' });
  }
  for (const p of people) p.role = p.role || roleOf(p.position);
  return people.filter(p => p.current !== 'left' && p.name);
}
const isSmall = c => !!c.employees && c.employees[1] <= 50;
function mainPerson(c, people) {
  const cand = people.filter(p => p.role in MAIN_ORDER);
  if (!cand.length) return null;
  const fresh = p => p.current === 'likely' ? 0 : 1;
  const key = isSmall(c) ? p => [fresh(p), ['owner', 'ceo'].includes(p.role) ? 0 : 1, MAIN_ORDER[p.role]] : p => [fresh(p), MAIN_ORDER[p.role]];
  return cand.map((p, i) => [key(p), i, p]).sort((a, b) => { for (let k = 0; k < a[0].length; k++) if (a[0][k] !== b[0][k]) return a[0][k] - b[0][k]; return a[1] - b[1]; })[0][2];
}
const lowLabel = l => /^[A-ZА-ЯЁ]{2}/.test(l) ? l : l.charAt(0).toLowerCase() + l.slice(1);
function route(c, main) {
  const who = main ? `${main.name} (${lowLabel(ROLE_LABELS[main.role] || 'ЛПР')})` : 'ответственного за рекламу';
  const steps = [];
  if (main?.phone) steps.push({ kind: 'direct', text: `Позвонить или написать ${main.name} напрямую: номер опубликован в открытом источнике`, value: pretty(normalize(main.phone) || main.phone) });
  if (main?.email) steps.push({ kind: 'email', text: `Письмо ${main.name}`, value: main.email });
  if (main && (main.telegram || main.linkedin)) steps.push({ kind: 'social', text: `Написать ${main.name} в ${main.telegram ? 'Telegram' : 'LinkedIn'}`, value: main.telegram || main.linkedin });
  for (const d of c.dept_contacts.filter(d => ['marketing', 'pr'].includes(d.dept) && d.value))
    steps.push({ kind: 'dept', text: `Написать в отдел ${d.dept === 'marketing' ? 'маркетинга' : 'PR'} и попросить связать с ${who}`, value: d.value });
  const mob = c.phones.find(p => p.kind === 'mobile');
  if (mob) steps.push({ kind: 'whatsapp', text: `WhatsApp-бот пишет на номер компании и узнаёт контакт: ${who}`, value: pretty(mob.number) });
  const land = c.phones.find(p => p.kind !== 'mobile');
  if (land) steps.push({ kind: 'call', text: `Позвонить в приёмную или отдел продаж и попросить соединить с ${who}`, value: pretty(land.number) });
  if (!steps.length) steps.push({ kind: 'search', text: 'Контактов нет: найти телефон компании в 2GIS или на сайте', value: '' });
  return steps;
}
function card(c, niche) {
  const people = livePeople(c), main = mainPerson(c, people);
  const roles = KEY_ROLES.map(r => {
    const found = people.filter(p => p.role === r).sort((a, b) => (a.current === 'likely' ? 0 : 1) - (b.current === 'likely' ? 0 : 1));
    return { role: r, label: ROLE_LABELS[r], search: found.length ? {} : searchLinks(c, r),
      people: found.map(p => ({ name: p.name, position: p.position, current: CURRENT[p.current] || p.current, current_code: p.current,
        phone: p.phone ? pretty(normalize(p.phone) || p.phone) : '', email: p.email || '', linkedin: p.linkedin || '', telegram: p.telegram || '',
        source: p.source || '', source_date: p.source_date || '', main: p === main })) };
  });
  return {
    main: main && { name: main.name, position: main.position, role: main.role, role_label: ROLE_LABELS[main.role] || '', current: CURRENT[main.current] || '', current_code: main.current, phone: main.phone ? pretty(normalize(main.phone) || main.phone) : '', email: main.email || '' },
    main_wanted: isSmall(c) ? niche.small_company_lpr : niche.lpr_roles[0],
    roles, others: people.filter(p => !KEY_ROLES.includes(p.role)).map(p => ({ name: p.name, position: p.position, source: p.source })),
    route: route(c, main), found_roles: roles.filter(r => r.people.length).map(r => r.role), ad_library: adLibraryLinks(c),
  };
}

// Кому и с какой задачей пишет бот: один номер на компанию.
// Рабочий мобильный ЛПР, если человек сам его опубликовал, иначе мобильный или WhatsApp компании.
function botTarget(c, cd) {
  const personal = cd.roles.flatMap(r => r.people).find(p => p.phone && kindOf(normalize(p.phone) || '') === 'mobile');
  if (personal) return { phone: normalize(personal.phone), name: personal.name, position: personal.position, kind: 'lpr',
    note: 'Рабочий номер ЛПР по рекламе, опубликован в открытом источнике. Он и решает: веди к встрече.' };
  const mob = c.phones.find(p => p.kind === 'mobile');
  if (!mob) return null;
  const m = cd.main;
  const hint = m ? ` По открытым источникам за это может отвечать ${m.name} (${lowLabel(m.role_label || 'ЛПР')}); имя называй, только если спросят, кого ищем.` : '';
  return { phone: mob.number, name: '', position: '', kind: 'company',
    note: 'Общий номер компании (отдел продаж или офис), это не ЛПР. Задача: вежливо узнать, кто отвечает за рекламу и маркетинг, и взять его контакт (contact_of_dm).' + hint };
}

module.exports = {
  normalize, kindOf, makePhone, findPhones, pretty, PHONE_KIND, newCompany, addPhone, addSource, roleOf, ROLE_LABELS, KEY_ROLES,
  htmlText, anchors, parsePage, peopleFromText, markPremium, estimateBudget, unitsText, contactQuality, score, card, botTarget, searchLinks, adLibraryLinks,
};
