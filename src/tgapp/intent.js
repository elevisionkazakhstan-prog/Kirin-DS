'use strict';
// Разбор запроса человека в понятный поиску интент: компания | человек | ниша.
const CITIES = ['алматы', 'астана', 'нур-султан', 'шымкент', 'караганда', 'актобе', 'тараз', 'павлодар', 'семей', 'атырау', 'костанай', 'усть-каменогорск', 'кызылорда', 'актау', 'тараз', 'туркестан', 'петропавловск', 'уральск'];
const NICHE_RE = /(стоматолог|зубн|клиник|медиц|больниц|поликлиник|диагност|лаборатор|ресторан|кафе|кофейн|пекарн|пиццер|суши|бар\b|отели|гостиниц|хостел|салон|красот|парикмахер|барбер|маникюр|ногтев|косметолог|спа\b|фитнес|спортзал|тренажер|йог|бассейн|автосервис|автомойк|шиномонтаж|автомастерск|аптек|банк\b|мфо|микрофинанс|юрид|адвокат|нотариус|недвижим|риелтор|застройщик|строительн|мебель|флорист|цветочн|детск\w* сад|садик|школ|курсы|обучени|магазин|супермаркет|минимаркет|одежд|бутик|электроник|типограф|полиграф|производств|оптов|дистрибьют|логист|страхов|турист|агентств)/i;
const NUM_RE = /(?:топ[-\s]?|первые\s+|лучших\s+|список\s+(?:из\s+)?)?(\d{1,2})\s*(?:компани|контакт|лпр|мест|шт|штук)/i;
const PERSON_RE = /^[А-ЯЁA-Z][а-яёa-z\-]+(?:\s+[А-ЯЁA-Z][а-яёa-z\-]+){1,2}$/;
// Ссылка на сайт компании в любом виде: https://bi.group, bi.group, www.bi.group/team
const URL_RE = /(?:(?:https?:\/\/)|(?:www\.))[^\s<>"']+|(?<![\w@.\/-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,10}(?:\/[^\s<>"']*)?/i;
const ROLE_HINT = /(директор|руководител|менеджер|маркетолог|владелец|основател|контакт\w*|лпр|найди|найти|узнай|собери|покажи)/i;

function detectCity(text, fallback = 'Алматы') {
  const m = String(text || '').toLowerCase().match(new RegExp('(' + CITIES.join('|') + ')', 'i'));
  if (!m) return fallback;
  const city = m[1];
  if (city === 'нур-султан') return 'Астана';
  return city.charAt(0).toUpperCase() + city.slice(1);
}

function cleanQuery(text) {
  let s = String(text || '').trim();
  // Снимаем вводные слова и роли (до нескольких раз: «найди ЛПР в BI Group» → «BI Group»)
  const lead = /^(?:дай|выведи|подбери|найди|найти|узнай|собери|покажи|мне|нужн[аыо]?|нужны|пожалуйста|хочу|контакты?|список|компани[а-яёa-z]*|лпр[а-яёa-z]*|руководител[а-яёa-z]*|директор[а-яёa-z]*|сотрудник[а-яёa-z]*|людей|люди|персонал|команду|всех|все|сайт[а-яёa-z]*|ссылк[а-яёa-z]*|топ[-\s]?\d+)(?:\s+(?:в|во|по|для|из))?\s+/gi;
  for (let i = 0; i < 6; i++) { const n = s.replace(lead, ''); if (n === s) break; s = n; }
  // Хвост после двоеточия/тире с ролями и критериями: «BI Group: маркетинг, директор»
  s = s.replace(/\s*[:\-—]\s*(?:маркетинг[а-яёa-z]*|директор[а-яёa-z]*|руководител[а-яёa-z]*|сотрудник[а-яёa-z]*|лпр[а-яёa-z]*|кто\s+работает|контакт[а-яёa-z]*|телефон[а-яёa-z]*|почт[а-яёa-z]*|email|e-mail|сайт[а-яёa-z]*).*$/gi, '');
  s = s.replace(/^(?:топ[-\s]?\d+|\d{1,2})\s*(?:компаний|компании|контактов|контакт\w*|лпр\w*|мест|шт\.?|штук)?\s*/i, '')
    .replace(/\s+(?:в|во|по|из|города?)\s+(алматы|алмате|астаны|астане|нур-султана|нур-султане|шымкента|шымкенте|караганды|караганде|актобе|тараза|таразе|павлодара|павлодаре|семея|семее|атырау|костаная|костанае|усть-каменогорска|усть-каменогорске|актау|кызылорды|кызылорде|туркестана|туркестане|петропавловска|петропавловске|уральска|уральске)(?![а-яёa-z])/gi, '')
    .replace(/\s+(?:с|и|где\s+есть|со)?\s*(?:телефонами|телефоном|номерами|контактами|контактами\s+лпр|почтой|email|e-mail|сайтами|адресами|отзывами)(?![а-яёa-z])/gi, '')
    .replace(/\s+(?:алматы|астана|нур-султан|шымкент|караганда|актобе|тараз|павлодар|семей|атырау|костанай|усть-каменогорск|актау|кызылорда|туркестан|петропавловск|уральск)\s*$/i, '')
    .replace(/[,.;:]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s;
}

// kind: auto|company|person|niche; text — пользовательский ввод
function parse(text, kind = 'auto', opts = {}) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Напишите компанию, ФИО или нишу');
  const low = raw.toLowerCase();
  const city = detectCity(raw, opts.city || 'Алматы');
  // ссылка на сайт компании — главный сценарий: находим всех людей компании
  const um = kind !== 'person' ? raw.match(URL_RE) : null;
  if (um) {
    let url = um[0].replace(/[.,;:!?)\]]+$/, '');
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    const rest = raw.replace(um[0], ' ').replace(/\s{2,}/g, ' ').trim();
    let hint = ''; try { hint = cleanQuery(rest); } catch { hint = ''; }
    const GENERIC = /^(сайт[а-яёa-z]*|ссылк[а-яёa-z]*|url|страниц[а-яёa-z]*|компани[а-яёa-z]*|фирм[а-яёa-z]*|организаци[а-яёa-z]*|все|всех|люди|людей|сотрудник[а-яёa-z]*|персонал|команда|контакт[а-яёa-z]*|найди|найти|покажи|список|лпр|руководител[а-яёa-z]*|информаци[а-яёa-z]*)$/i;
    hint = hint.split(/\s+/).filter(w => w && !GENERIC.test(w) && !CITIES.some(cc => cc.toLowerCase() === w.toLowerCase())).join(' ').trim();
    if (!hint || hint.length > 60) hint = '';
    return { kind: 'site', query: url, city, limit: 1, name: hint || undefined };
  }
  let n = opts.limit ? Number(opts.limit) : 0;
  const nm = raw.match(NUM_RE); if (!n && nm) n = Number(nm[1]);
  if (!n) { const m0 = low.match(/^(?:найди|найти|покажи|дай|подбери|нужно|нужны|хочу|мне)\s+(?:мне\s+)?(\d{1,2})(?!\d)/); if (m0) n = Number(m0[1]); }
  if (!n) { const mt = low.match(/топ[-\s]?(\d{1,2})(?!\d)/); if (mt) n = Number(mt[1]); }
  const explicitTop = /топ[-\s]?\d|список|компаний/i.test(raw);

  if (kind === 'person') {
    return { kind: 'person', query: cleanQuery(raw).replace(ROLE_HINT, '').trim() || raw, city, limit: 1 };
  }
  if (kind === 'company') {
    // можно перечислить несколько компаний: через запятую, перевод строки или «;»
    const whole = cleanQuery(raw) || raw;
    const names = whole.split(/[\n;,]+/).map(x => x.trim()).filter(Boolean);
    return { kind: 'company', query: names.length > 1 ? names.slice(0, 20) : names[0] || raw, city, limit: names.length > 1 ? names.length : (n || 3) };
  }
  if (kind === 'niche') {
    const q = cleanQuery(raw) || raw;
    return { kind: 'niche', query: q, city, limit: Math.max(1, Math.min(20, n || 10)) };
  }
  // auto
  if (NICHE_RE.test(low) || explicitTop) {
    const q = cleanQuery(raw) || raw;
    return { kind: 'niche', query: q, city, limit: Math.max(1, Math.min(20, n || 10)) };
  }
  // ФИО: 2–3 слова с заглавных, без кавычек и ООО/ТОО
  const probe = raw.replace(ROLE_HINT, '').trim().replace(/[.?!]+$/, '');
  if (PERSON_RE.test(probe) && !/(тоо|ао|ип|компания|group|center|центр|банк|school|school|clinic|клиника|market|studio|строй|моторс|kz)/i.test(probe)) {
    return { kind: 'person', query: probe, city, limit: 1 };
  }
  const whole = cleanQuery(raw) || raw;
    const names = whole.split(/[\n;,]+/).map(x => x.trim()).filter(Boolean);
  return { kind: 'company', query: names.length > 1 ? names.slice(0, 20) : names[0] || raw, city, limit: names.length > 1 ? names.length : (n || 3) };
}

function describe(intent) {
  const names = { company: 'Компания', person: 'Человек', niche: 'Ниша', site: 'Сайт компании' }[intent.kind] || intent.kind;
  const q = Array.isArray(intent.query) ? `${intent.query.length} компаний` : intent.query;
  return `${names}: ${q} · ${intent.city}${intent.kind === 'niche' ? ` · топ-${intent.limit}` : ''}`;
}

module.exports = { parse, describe, detectCity, cleanQuery, CITIES, URL_RE };
