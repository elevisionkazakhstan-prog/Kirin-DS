'use strict';
// Цепочка поиска ЛПР: сайт целиком → пресса/новости → hh.kz (контактные лица маркетинга) → Void (@Voidtebot) → маршрут через бота.
// Каждый человек хранит ссылку-источник, тип контакта, уверенность 1-3 и статус.
const core = require('./core');
const emailMod = require('./email');
const linkedinMod = require('./linkedin');
const instagramMod = require('./instagram');

const NAME_SRC = '(?:[А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]+(?:-[А-ЯЁ][а-яё]+)?|[A-Z][a-z]+(?:-[A-Z][a-z]+)?)';
const FULL_RE = new RegExp(`(?<!\\p{L})(${NAME_SRC})\\s+(${NAME_SRC})(?:\\s+(${NAME_SRC}))?(?!\\p{L})`, 'gu');
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const COMMON_EMAIL = /^(info|sales|hello|office|admin|mail|contact|reception|zakupki|hr|job|marketing|pr|press|reklama|news)@/i;
const PAIR_RE = new RegExp(`^${NAME_SRC}\\s+${NAME_SRC}(\\s+${NAME_SRC})?$`, 'u');
const NOT_POSITION = /^(отдел|департамент|управление|служба|группа|команда|направление)\b/i;
const TARGET = ['marketing', 'marketer', 'pr', 'commercial', 'owner', 'ceo'];
const PRIORITY = [
  [/команд|team|руководств|management|наши люди|сотрудник|people|лидер|персонал/i, 0],
  [/о компании|о нас|about|біз туралы|истори[яю]/i, 1],
  [/пресс|press|новост|news|медиа|сми|блог|blog|публикац/i, 2],
  [/ваканс|career|job|работ[аеу]|join/i, 3],
  [/контакт|contact|байланыс|реквизит/i, 4],
  [/партнер|клиент|отзыв|review|кейс|thanks/i, 5],
];
const SKIP_EXT = /\.(jpe?g|png|gif|webp|svg|css|js|zip|rar|docx?|xlsx?|pptx?)($|\?)/i;

function cleanPos(s) {
  return String(s || '').replace(/[\u200b-\u200f]/g, '').replace(EMAIL_RE, '').replace(/\+?\d[\d\s\-()]{8,}\d/g, '')
    .replace(/^[\s,—–\-:|•·]+|[\s,—–\-:|•·]+$/g, '').replace(/\s+/g, ' ').trim();
}
function hasNameLine(l) { return (String(l).match(FULL_RE) || []).length > 0 || PAIR_RE.test(String(l).trim()); }
function stripNameLess(l) { return String(l || '').trim(); }
const SENTENCE_VERB = /\b(стал|стала|стали|назвал|назвала|назван|признан|получил|получила|вош[её]л|вошла|возглавил|возглавила|отметил|рассказал|рассказала|сообщил|сообщила|заявил|заявила|подписал|открыл|открыла|пров[её]л|встретил|победил|победила|занял|заняла|выиграл|запустил|объявил|объявила|принял|приняла|назначен|назначена|избран|избрана|уволен|покинул)\b/i;
// сильное слово должности: отсекает «должности» вроде «впечатлений от просмотра контента» из новостей
const ROLE_WORD = /(директор|руководител|начальник|заместител|менеджер|специалист|маркетолог|главн|ведущ|старш|младш|президент|председател|основател|учредител|владел|партн[её]р|бухгалтер|юрист|аналитик|инженер|разработчик|дизайнер|координатор|секретар|ассистент|супервайзер|эксперт|консультант|оператор|логист|редактор|копирайт|рекрутер|кассир|администратор|продавец|врач|SMM|HR|дирекц|дирекци|управляющ|коммерческ|финансов|исполнительн|шеф|глава|лид\b|director|manager|officer|head\b|lead\b|specialist|founder|owner|partner|analyst|engineer|developer|designer|marketer|sales|account|president|chief|ceo|cfo|cto|coo|cmo|expert|consultant|coordinator|assistant|secretary|administrator|supervisor|editor|lawyer|accountant|recruiter|architect|technician|master|chef)/iu;
function isRole(s) { const p = cleanPos(s); return p.length >= 3 && p.length <= 110 && ROLE_WORD.test(p) && !NOT_POSITION.test(p) && !SENTENCE_VERB.test(p) && core.roleOf(p) !== 'other'; }
function normPhone(n) { return n && core.kindOf(n) === 'mobile' ? n : ''; }
const NAME_STOP = /^(лучших|лучшие|ведущих|крупнейших|известных|таких|наших|всех|новых|первых|air|astana|group|holding|company|bank|best|top|leading|largest|new|our|all|such|kz|llp|jsc|too|ao|forum|growth|vision|gaming|dolby|project|digital|marketing|media|news|press|team|about|contact|contacts|services|solutions|products|catalog|delivery|payment|bonus|sale|shop|store|online|official|site|home|main|menu|search|login|cart|order|price|review|reviews|blog|career|careers|jobs|partners|clients|city|street|korea|kazakhstan|asia|europe|world|global|international|national|center|centre|institute|university|school|clinic|hotel|restaurant|studio|agency|consulting|labs?|tech|software|systems|network|cloud|smart|home|real|estate|build|construction|energy|oil|gas|food|auto|cars|travel|tour|tourism|fashion|beauty|health|sport|sports|music|art|design|photo|video|film|event|events|expo|award|awards|prize|winner|best|top|new|now|free|buy|more|read|all|view|open|see|get|book|call|email|phone|address|map|time|work|works|working|jobs|apply|send|share|like|follow|subscribe|learn|info|information|details|more|back|next|prev|skip|close|ok|yes|no)$|^(air|astana|group|holding|company|bank|kaspi|halyk|forte|jusan|freedom|beeline|kcell|activ|tele2|samsung|начальник|директор|заместитель|руководитель|председатель|глава|шеф|главный|старший|ведущий|менеджер|специалист|маркетолог|директор|отдел|отделение|управление|департамент|служба|группа|команда|компания|банк|центр|фонд|холдинг|корпорация|ассоциация|союз|палата|агентство|клиника|стоматология|лаборатория|аптека|ресторан|кафе|салон|магазин|сеть|страховая|страхование|инвестиционный|инвестиционная|лучший|лучшая|народный|народная|сберегательный|республика|республиканский|казахстан|алматы|город|совет|директоров|правления|актив|капитал|партнер|партнёр|партнеры|реклама|маркетинг|продажи|проект|проекты|развитие|бизнес|продукт|сервис|технологии|система|регион|область|филиал|представительство|сми|журнал|газета|телеканал|портал|премия|конкурс|выставка|форум)$/i;
const CITY_STOP = /^(киев|украина|москва|россия|казань|ташкент|бишкек|астана|алматы|шымкент|караганда|актау|атырау|павлодар|усть|семей|тараз|кызылорда|костанай|петропавловск|уральск|туркестан|москва|петербург|беларусь|грузия|узбекистан|киргизия|таджикистан|турция|китай|европа|азия|сша|германия|франция|лондон|дубай)$/i;
const ORG_PREFIX = /^(отдел|управлен|департамент|служб|групп|команд|компан|банк|центр|фонд|холдинг|корпорац|ассоциац|союз|палат|агентств|клиник|стоматолог|лаборатор|аптек|ресторан|кафе|салон|магазин|сет[ьи]|страхов|инвестиц|народн|республик|казахстан|совет|правлен|актив|капитал|партн[её]р|реклам|маркетинг|продаж|проект|сервис|технолог|систем|филиал|представительств|журнал|газет|телеканал|портал|преми|конкурс|выставк|форум)/i;
function looksPersonName(s) {
  const t = String(s || '').trim();
  if (!PAIR_RE.test(t)) return false;
  const w = t.split(/\s+/);
  if (NAME_STOP.test(w[0]) || NAME_STOP.test(w[w.length - 1])) return false;
  if (ORG_PREFIX.test(w[0]) || ORG_PREFIX.test(w[w.length - 1])) return false;
  if (CITY_STOP.test(w[0]) && CITY_STOP.test(w[w.length - 1])) return false;
  if (CITY_STOP.test(w[0]) || CITY_STOP.test(w[w.length - 1])) return false;
  return true;
}
function normName(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim(); }
// основа слова без падежных окончаний: «Смагулову» → «смагул», «Смагулова» → «смагул»
function stem(w) { let x = String(w || '').toLowerCase().replace(/ё/g, 'е'); for (let i = 0; i < 2; i++) x = x.replace(/(ой|ей|ою|ею|ами|ями|ыми|ими|ого|его|ому|ему|ых|их|ов|ев|ин|ын|ым|им|ую|юю|ом|ем|ах|ях|а|я|у|ю|е|ы|и|о|ь)$/, ''); return x; }
function samePerson(a, b) {
  if (normName(a) === normName(b)) return true;
  const A = String(a || '').trim().split(/\s+/), B = String(b || '').trim().split(/\s+/);
  if (A.length < 2 || B.length < 2) return false;
  const s1 = stem(A[A.length - 1]), s2 = stem(B[B.length - 1]);
  return s1.length >= 3 && s1 === s2 && stem(A[0]).length >= 3 && stem(A[0]) === stem(B[0]);
}
function nameKey(p) { return normName(p.name); }

// ---------- 1. разбор страницы: люди + их личные контакты рядом с именем ----------
function isCompanyWord(name, opts) {
  const w0 = String(name || '').split(' ')[0].toLowerCase();
  if (w0.length < 3) return false;
  const src = `${(opts && opts.company) || ''} ${(opts && opts.domain) || ''} ${(opts && opts.site) || ''}`.toLowerCase();
  const dom = src.replace(/^https?:\/\//, '').split('/')[0].split(' ').find(x => x.includes('.')) || '';
  const base = dom.split('.')[0] || '';
  return base.length >= 4 && (w0 === base || base.startsWith(w0) && w0.length >= 5);
}
function extractPeople(text, url, opts = {}) {
  const lines = String(text || '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out = [];
  lines.forEach((ln, i) => {
    if (ln.length > 220) return;
    for (const m of ln.matchAll(FULL_RE)) {
      const name = m[0];
      if (opts.company && normName(name) === normName(opts.company)) continue;
      // латинские имена — только из двух слов (Dolby Vision Gaming, Kazakhstan Growth Forum — не люди)
      if (/[A-Za-z]/.test(name.split(' ').pop()) && name.split(' ').length > 2) continue;
      // «Technodom Operator» — название самой компании, а не человек
      if (isCompanyWord(name, opts)) continue;
      if (/^(Республика|Политика|Наши|Отдел|Главный)/.test(name)) continue;
      if (!looksPersonName(name)) continue;
      const before = cleanPos(ln.slice(0, m.index)), after = cleanPos(ln.slice(m.index + name.length));
      let position = '', posLine = i;
      if (isRole(after)) position = after;
      else if (isRole(before)) position = before;
      else if (i + 1 < lines.length && lines[i + 1].length < 90 && isRole(lines[i + 1])) { position = cleanPos(lines[i + 1]); posLine = i + 1; }
      // должность строкой выше — только для карточек «должность / имя», и не забираем её у человека строкой выше
      else if (i > 0 && !(i >= 2 && hasNameLine(lines[i - 2])) && lines[i - 1].length < 90 && isRole(lines[i - 1])) { position = cleanPos(lines[i - 1]); posLine = i - 1; }
      FULL_RE.lastIndex = 0;
      if (!position) continue;
      if (position.includes(',')) { const head = position.split(',')[0].trim(); const tail = position.split(',').pop().trim(); if (isRole(tail)) position = tail; else if (isRole(head)) position = head; }
      position = position.replace(/[.;]+$/, '').slice(0, 100);
      // личные контакты: только строки своей карточки (имя/должность и до 2 строк после),
      // останавливаемся на следующем имени, чтобы не взять контакты соседа
      const start = Math.min(i, posLine), end = Math.max(i, posLine);
      const own = [lines[start]];
      for (let k = start + 1; k <= end; k++) own.push(lines[k]);
      for (let k = end + 1, add = 0; k < lines.length && add < 2; k++, add++) { if (hasNameLine(lines[k])) break; own.push(lines[k]); }
      const win = own.join('\n');
      const phones = core.findPhones(win).filter(normPhone);
      const emails = (win.match(EMAIL_RE) || []).map(e => e.replace(/\.+$/, '').toLowerCase()).filter(e => !COMMON_EMAIL.test(e) && !/\.(png|jpe?g|webp|svg)$/i.test(e));
      const phone = phones.length === 1 ? phones[0] : (core.findPhones(own[0]).filter(normPhone)[0] || '');
      const email = emails.length === 1 ? emails[0] : '';
      if (out.some(p => samePerson(p.name, name))) continue;
      out.push({
        name: m[1] + ' ' + m[2] + (m[3] ? ' ' + m[3] : ''), position, role: core.roleOf(position),
        source: opts.source || url, source_date: opts.source_date || '', current: opts.current || 'likely',
        phone, email, whatsapp: '', telegram: '', linkedin: opts.linkedin || '', instagram: '',
        contact_type: phone ? 'рабочий мобильный' : email ? 'рабочий email' : '', found_via: opts.via || 'сайт',
        confidence: opts.confidence || (position && phone ? 3 : position ? 2 : 1), status: '', checked_date: '',
      });
    }
  });
  return out;
}

function sameText(a, b) { const A = String(a || '').toLowerCase().split(/[^а-яa-z]+/).filter(Boolean).map(stem).sort().join(' '); const B = String(b || '').toLowerCase().split(/[^а-яa-z]+/).filter(Boolean).map(stem).sort().join(' '); return A === B; }
function mergePerson(c, p) {
  const ex = c.people.find(x => samePerson(x.name, p.name));
  if (!ex) { c.people.push({ ...p }); return p; }
  const fromCore = !ex.found_via; // запись, сделанную старым шаблоном core.parsePage, уточняем нашими данными
  // дополняем пустые поля, не перетираем источник уже найденного контакта
  for (const k of ['phone', 'email', 'telegram', 'linkedin', 'instagram', 'whatsapp', 'contact_type']) if (!ex[k] && p[k]) ex[k] = p[k];
  if (fromCore && p.position) { ex.position = p.position; ex.role = p.role; ex.found_via = p.found_via; ex.confidence = p.confidence || 1; ex.source = p.source || ex.source; }
  else if (p.position && p.position.length > (ex.position || '').length && (ex.found_via === 'сайт' || ex.found_via === 'пресса') && !p.position.includes('—') && !sameText(ex.position, p.position)) ex.position = p.position;
  if (ex.found_via && p.found_via && p.found_via !== ex.found_via && (p.phone || p.email) && !ex.contact_type) { /* контакт из другого источника */ }
  if ((p.confidence || 0) > (ex.confidence || 0)) ex.confidence = p.confidence;
  if (p.source && !String(ex.source || '').includes(p.source) && (p.phone || p.email || !ex.source)) ex.source = p.source;
  return ex;
}

function isGroupText(t) { return /^(Отдел|Департамент|Управление|Служба|Группа|Команда)\b/i.test(cleanPos(t)); }
// должности-«отделы» из блока команды не считаем людьми
function filterPeople(list) { return list.filter(p => p.name && p.position && !isGroupText(p.position) && !isGroupText(p.name)); }

// ---------- 2. сайт целиком ----------
function normUrl(site) {
  const s = /^https?:/i.test(site) ? site : 'https://' + site;
  try { const u = new URL(s); return u.origin + u.pathname; } catch { return ''; }
}
function pageScore(url) {
  for (const [re, sc] of PRIORITY) if (re.test(decodeURIComponent(url))) return sc;
  return 9;
}
async function deepSite(http, c, { maxPages = 18, timeout, budget } = {}) {
  const start = normUrl(c.website || '');
  const res = { pages: [], people: 0, error: '', tg: [] };
  if (!start) return res;
  // у сайта свой лимит времени: медленный/недоступный сайт не должен съедать весь бюджет поиска
  const t0 = Date.now();
  const over = () => !!budget && Date.now() - t0 > budget;
  const fetchHtml = async (u) => {
    if (over()) return '';
    let h = await http.get(u, { timeout }).catch(() => '');
    if (!h || (/just a moment|enable javascript|checking your browser|cf-browser-verification/i.test(h) && h.length < 8000)) {
      const wb = over() ? '' : await http.get('https://web.archive.org/web/2024id_/' + u, { robots: false, timeout: Math.max(timeout || 0, 12000) }).catch(() => '');
      if (wb && wb.length > 500 && !/just a moment/i.test(wb)) h = wb;
    }
    if (!h || (/just a moment|enable javascript|checking your browser|cf-browser-verification/i.test(h) && h.length < 8000)) {
      const jr = over() ? '' : await http.get('https://r.jina.ai/' + u, { robots: false, timeout: Math.max(timeout || 0, 15000) }).catch(() => '');
      if (jr && jr.length > 300 && !/Just a moment/i.test(jr)) {
        // markdown-ссылки Jina превращаем в обычные <a>, иначе обход страниц теряет ссылки на «Команду» и «О нас»
        const md = jr.replace(/&/g, '&amp;').replace(/</g, '&lt;')
          .replace(/\[([^\]\n]{1,120})\]\((https?:\/\/[^)\s]{1,300})\)/g, '<a href="$2">$1</a>');
        h = '<html><body>' + md + '</body></html>';
      }
    }
    return h || '';
  };
  let html = await fetchHtml(start);
  if (!html) { res.error = 'сайт не открылся'; return res; }
  let host; try { host = new URL(start).host.replace(/^www\./, ''); } catch { return res; }
  const seen = new Set(), queue = [];
  const addLinks = (page, base) => {
    for (const a of core.anchors(page)) {
      let u; try { u = new URL(a.href, base); } catch { continue; }
      // ссылки на Telegram-канал компании — отдельная ветка цепочки (подписи и контакты в постах)
      if (/^(t\.me|telegram\.me)$/i.test(u.host)) {
        const nm = u.pathname.split('/').filter(Boolean)[0] || '';
        if (nm && !/^(s|share|joinchat|addstickers|proxy|socks|setlanguage|iv)$/i.test(nm) && !res.tg.includes(nm)) res.tg.push(nm);
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || u.host.replace(/^www\./, '') !== host) continue;
      u.hash = ''; const href = u.href;
      if (SKIP_EXT.test(u.pathname) || seen.has(href)) continue;
      if (!PRIORITY.some(([re]) => re.test(decodeURIComponent(u.pathname) + ' ' + (a.text || '')))) continue;
      seen.add(href); queue.push({ href, score: pageScore(u.pathname) });
    }
  };
  const visit = async (url, pageHtml) => {
    c.addSource ? 0 : core.addSource(c, url);
    res.pages.push(url);
    core.parsePage(pageHtml, url, c);
    const txt = core.htmlText(pageHtml);
    const got = filterPeople(extractPeople(txt, url, { company: c.name, via: 'сайт', confidence: 2 }));
    for (const p of got) { mergePerson(c, p); res.people++; }
    addLinks(pageHtml, url);
  };
  // sitemap: если есть — добавляем «глубокие» страницы команд/прессы (в т.ч. вложенные sitemap-индексы)
  const locsOf = (xml) => {
    const out = [];
    for (const m of String(xml || '').matchAll(/<loc>([^<]+)<\/loc>/g)) out.push(m[1].trim());
    // Jina отдаёт xml как markdown-ссылки
    for (const m of String(xml || '').matchAll(/\]\((https?:\/\/[^)\s]+\.xml[^)\s]*)\)/g)) out.push(m[1].trim());
    return [...new Set(out)];
  };
  try {
    const origin = new URL(start).origin;
    const smUrl = origin + '/sitemap.xml';
    const sm = over() ? '' : await fetchHtml(smUrl);
    let locs = locsOf(sm);
    const subs = locs.filter(u => /\.xml(\?|$)/i.test(u)).slice(0, 5);
    for (const sub of subs) {
      if (over()) break;
      const xml = await fetchHtml(sub);
      locs = locs.concat(locsOf(xml));
    }
    for (const raw of locs) {
      if (/\.xml(\?|$)/i.test(raw)) continue;
      let u; try { u = new URL(raw, origin); } catch { continue; }
      if (u.host.replace(/^www\./, '') !== host) continue;
      if (PRIORITY.some(([re]) => re.test(decodeURIComponent(u.pathname)))) { const href = u.href; if (!seen.has(href) && href !== start) { seen.add(href); queue.push({ href, score: pageScore(u.pathname) }); } }
    }
  } catch { /* нет sitemap */ }
  // типовые адреса страниц о компании — на случай, если ссылок в меню нет
  for (const path of ['/about', '/about-us', '/o-kompanii', '/about/team', '/team', '/komanda', '/rukovodstvo', '/management', '/about/leadership', '/leadership']) {
    try { const u = new URL(path, start); if (u.host.replace(/^www\./, '') === host && !seen.has(u.href)) { seen.add(u.href); queue.push({ href: u.href, score: 0.5 }); } } catch { /* */ }
  }
  seen.add(start);
  await visit(start, html);
  let n = 1;
  while (queue.length && n < maxPages && !over()) {
    queue.sort((a, b) => a.score - b.score);
    const { href } = queue.shift();
    if (res.pages.includes(href)) continue;
    const page = await fetchHtml(href);
    if (!page) continue;
    n++;
    await visit(href, page);
  }
  res.people = c.people.length;
  return res;
}

// ---------- 3. пресса и новости ----------
function decodeEnt(s) { return String(s || '').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&'); }
function rssItems(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const b = m[1], g = tag => { const x = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)); return x ? decodeEnt(x[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : ''; };
    out.push({ title: g('title'), link: g('link'), date: g('pubDate'), description: g('description') });
  }
  return out;
}
function companyTokens(c) {
  return String(c.name || '').toLowerCase().replace(/[«»"()]/g, ' ').split(/[\s,]+/).filter(w => w.length >= 4).slice(0, 2);
}
function mentionsCompany(text, c) {
  const t = String(text || '').toLowerCase(), toks = companyTokens(c);
  return toks.some(w => t.includes(w));
}
async function newsSearch(http, c, { maxArticles = 3, timeout } = {}) {
  const out = { queries: [], articles: [], people: 0, error: '' };
  const name = c.name.replace(/[«»"]/g, '');
  const qs = [`"${name}" директор по маркетингу`, `"${name}" маркетинг`, `"${name}" бренд-менеджер`, `"${name}" PR`, `"${name}" коммерческий директор`];
  const items = [];
  for (const q of qs.slice(0, 4)) {
    out.queries.push(q);
    Buffered: {
      const gn = await http.get('https://news.google.com/rss/search', { params: { q, hl: 'ru', gl: 'KZ', ceid: 'KZ:ru' }, robots: false, timeout });
      let got = rssItems(gn);
      if (!got.length) {
        const bing = await http.get('https://www.bing.com/news/search', { params: { q, format: 'RSS' }, robots: false, timeout });
        got = rssItems(bing);
      }
      got = got.filter(it => mentionsCompany(it.title + ' ' + it.description, c)).slice(0, 3);
      for (const it of got) if (!items.some(x => x.link === it.link)) items.push({ ...it, q });
      if (got.length) break Buffered;
    }
  }
  // по заголовкам: «Иван Иванов, директор по маркетингу …»
  for (const it of items) {
    const fromTitle = extractPeople(it.title.replace(/\s+[-—|]\s+[^-—|]+$/, ''), it.link, { company: c.name, via: 'пресса', source_date: it.date, confidence: 2 });
    for (const p of fromTitle) { mergePerson(c, p); out.people++; }
  }
  for (const it of items.filter(x => /^https?:/.test(x.link)).slice(0, maxArticles)) {
    const page = await http.get(it.link, { timeout });
    if (!page) continue;
    out.articles.push(it.link);
    core.addSource(c, it.link);
    const txt = core.htmlText(page);
    if (!mentionsCompany(txt.slice(0, 4000), c) && !mentionsCompany(txt, c)) continue;
    const got = filterPeople(extractPeople(txt, it.link, { company: c.name, via: 'пресса', source_date: it.date, confidence: 2 }));
    for (const p of got) { p.current = 'likely'; mergePerson(c, p); out.people++; }
  }
  return out;
}

// ---------- 4. hh.kz: контактное лицо в вакансиях маркетинга ----------
const MKT_VAC = /маркет|бренд|smm|таргет|реклам|pr\b|пиар|digital|контент|коммуникац/i;
async function hhContacts(http, c, area, { maxVac = 8, timeout } = {}) {
  const res = { employer: '', vacancies: [], people: 0 };
  if (!area) return res;
  const headers = { 'HH-User-Agent': http.ua };
  const emp = await http.get('https://api.hh.ru/employers', { params: { text: c.name, area, only_with_vacancies: 'true' }, headers, json: true, robots: false, timeout });
  const m = (emp?.items || []).find(e => (e.name || '').toLowerCase().includes(c.name.toLowerCase()) || c.name.toLowerCase().includes((e.name || '').toLowerCase()));
  if (!m) return res;
  const url = m.alternate_url || `https://hh.kz/employer/${m.id}`;
  c.provider_ids = { ...(c.provider_ids || {}), hh_employer: m.id };
  res.employer = url;
  const vac = await http.get('https://api.hh.ru/vacancies', { params: { employer_id: m.id, per_page: 100 }, headers, json: true, robots: false, timeout });
  const mkt = (vac?.items || []).filter(v => MKT_VAC.test(v.name || '')).slice(0, maxVac);
  for (const v of mkt) {
    const d = await http.get('https://api.hh.ru/vacancies/' + v.id, { headers, json: true, robots: false, timeout });
    const link = d?.alternate_url || v.alternate_url || url;
    res.vacancies.push(v.name + ' — ' + link);
    for (const ct of d?.contacts || []) {
      const cname = String(ct.name || '').trim();
      if (!cname) continue;
      const phone = (ct.phones || []).map(p => core.normalize((p.country || '') + (p.city || '') + (p.number || ''))).find(normPhone) || '';
      const email = (ct.email || '').toLowerCase();
      if (!c.dept_contacts.some(x => x.source === link && x.name === cname)) c.dept_contacts.push({ label: 'hh: ' + (v.name || ''), name: cname, position: v.name || '', role: core.roleOf(v.name || ''), email, phone, source: link });
      if (looksPersonName(cname)) {
        mergePerson(c, { name: cname, position: v.name || '', role: core.roleOf(v.name || ''), source: link, source_date: '', current: 'likely', phone, email,
          whatsapp: '', telegram: '', linkedin: '', instagram: '', contact_type: phone ? 'рабочий мобильный' : email ? 'рабочий email' : '', found_via: 'hh.kz', confidence: 2, status: '', checked_date: '' });
        res.people++;
      }
    }
  }
  return res;
}

// ---------- 4b. Telegram-канал компании: посты, подписи, контакты «по вопросам рекламы» ----------
// Публичный веб-просмотр канала (t.me/s/<name>) открывается без входа в аккаунт.
async function telegramChannel(http, name, c, { maxPosts = 20, timeout } = {}) {
  const res = { channel: '', posts: 0, people: 0, error: '' };
  const nm = String(name || '').replace(/^@|^https?:\/\/t\.me\/(s\/)?/i, '').replace(/\/+$/, '');
  if (!nm) return res;
  res.channel = nm;
  const html = await http.get('https://t.me/s/' + nm, { timeout });
  if (!html) { res.error = 'канал не открылся'; return res; }
  const blocks = String(html).split('tgme_widget_message_wrap').slice(1, maxPosts + 1);
  for (const b of blocks) {
    const post = (b.match(/data-post="([^"]+)"/) || [])[1] || '';
    const url = post ? 'https://t.me/' + post : 'https://t.me/s/' + nm;
    const body = b.split('tgme_widget_message_footer')[0];
    const txt = core.htmlText(body).replace(/\u00a0/g, ' ');
    if (!txt.trim()) continue;
    res.posts++;
    const phones = core.findPhones(txt).filter(n => normPhone(n));
    const emails = (txt.match(EMAIL_RE) || []).map(e => e.toLowerCase().replace(/\.+$/, '')).filter(e => !COMMON_EMAIL.test(e));
    const tg = [...new Set((txt.match(/@[A-Za-z][A-Za-z0-9_]{4,31}/g) || []).map(x => x.slice(1)))].filter(x => x.toLowerCase() !== nm.toLowerCase());
    core.addSource(c, url);
    const people = filterPeople(extractPeople(txt, url, { company: c.name, via: 'telegram-канал', confidence: 2 }));
    for (const p of people) {
      // контакт из того же поста — только если он там один (не приписываем чужой номер)
      if (!p.phone && phones.length === 1) p.phone = phones[0];
      if (!p.email && emails.length === 1) p.email = emails[0];
      if (!p.telegram && tg.length === 1) p.telegram = tg[0];
      if (!p.contact_type) p.contact_type = p.phone ? 'рабочий мобильный' : p.email ? 'рабочий email' : p.telegram ? 'мессенджер' : '';
      mergePerson(c, p); res.people++;
    }
    // контактное лицо без должности: «По вопросам рекламы — @nick» / «реклама: Имя Фамилия, +7…»
    if (!people.length) {
      const m = txt.match(/(?:реклам\w*|маркетинг\w*|сотрудничеств\w*|по вопросам|контакт\w*)[^\n]{0,60}?(?:\+?7[\d\s\-()]{9,}|@[A-Za-z][A-Za-z0-9_]{4,31})/i);
      if (m) {
        const ph = (m[0].match(/\+?7[\d\s\-()]{9,}/) || [])[0];
        const nick = (m[0].match(/@[A-Za-z][A-Za-z0-9_]{4,31}/) || [])[0];
        if (!c.dept_contacts.some(x => x.source === url)) c.dept_contacts.push({ label: 'telegram-канал: ' + nm, name: '', position: 'по вопросам рекламы', role: 'marketing',
          phone: ph ? core.normalize(ph) : '', email: '', telegram: nick ? nick.slice(1) : '', source: url });
      }
    }
  }
  return res;
}

// ---------- 5. Void (@Voidtebot): запросы и разбор отчёта ----------
function voidQueries(p, c) {
  const name = p.name.replace(/\s+/g, ' ').trim();
  const qs = [];
  if (p.linkedin) qs.push({ label: 'профиль LinkedIn', q: p.linkedin });
  if (p.phone && normPhone(core.normalize(p.phone) || '')) qs.push({ label: 'телефон', q: core.normalize(p.phone).replace('+', '') });
  if (p.email) qs.push({ label: 'email', q: p.email });
  if (p.telegram) qs.push({ label: 'telegram', q: '@' + String(p.telegram).replace(/^@/, '') });
  if (p.birth_date) qs.push({ label: 'ФИО + дата рождения', q: `${name} ${p.birth_date}` });
  if (p.email_guess) qs.push({ label: 'угаданный рабочий email (проверить, есть ли в утечках)', q: p.email_guess });
  qs.push({ label: 'ФИО', q: name });
  if (c.city) qs.push({ label: 'ФИО + город', q: `${name} ${c.city}` });
  qs.push({ label: 'ФИО + компания', q: `${name} ${c.name}` });
  return qs;
}
function voidPrompt(p, c) {
  return [
    'Найди контакт ЛПР через @Voidtebot.',
    `Человек: ${p.name}${p.position ? ' — ' + p.position : ''}${p.role ? ' (' + (core.ROLE_LABELS[p.role] || p.role) + ')' : ''}`,
    `Компания: ${c.name}${c.city ? ', ' + c.city : ''}${c.website ? ' — ' + c.website : ''}.`,
    'Запросы по порядку (первый, что даст результат):',
    ...voidQueries(p, c).map((x, i) => `${i + 1}. [${x.label}] ${x.q}`),
    'Нужно: мобильный телефон и/или email. Если бот нашёл только чужие/старые данные — напиши «не найдено».',
  ].join('\n');
}
// Понимает JSON-отчёт report.void.ltd ({status, data:{groups:{...records:[...]}}}) и обычный текст
function parseVoidReport(input) {
  let d = input;
  if (typeof input === 'string') { const s = input.trim(); if (/^[{[]/.test(s)) { try { d = JSON.parse(s); } catch { d = null; } } }
  const res = { phones: [], emails: [], names: [], workplaces: [], roles: [], sources: [], records: 0, query: '' };
  const push = (arr, v) => { v = String(v || '').trim(); if (v && !arr.includes(v)) arr.push(v); };
  if (d && typeof d === 'object') {
    res.query = String(d.data?.query || '').trim();
    const groups = d.data?.groups || {};
    // профиль содержит сводку по телефонам и email, которых может не быть в группах
    for (const f of d.data?.profile_all || []) {
      const vals = f.values || [];
      for (const v of vals) {
        if (f.field === 'Телефон') { const n = core.normalize(String(v.value || '').replace(/\D/g, '')); if (normPhone(n)) push(res.phones, n); }
        if (f.field === 'Email') push(res.emails, String(v.value || '').toLowerCase());
      }
    }
    for (const [g, grp] of Object.entries(groups)) {
      for (const r of grp.records || []) {
        res.records++;
        push(res.sources, 'Void / ' + g);
        if (r['Телефон']) { const n = core.normalize(String(r['Телефон']).replace(/\D/g, '')); if (normPhone(n)) push(res.phones, n); }
        if (r['Email']) push(res.emails, String(r['Email']).toLowerCase());
        if (r['Email отправителя']) push(res.emails, String(r['Email отправителя']).toLowerCase());
        // Void пишет ФИО вместе с датой рождения: «Иванова Анна Петровна 29.06.1999»
        const cleanFio = v => String(v || '').replace(/\b\d{1,2}[.\/]\d{1,2}[.\/]\d{2,4}\b/g, '').replace(/\s+/g, ' ').trim();
        if (r['ФИО'] && looksPersonName(cleanFio(r['ФИО']))) push(res.names, cleanFio(r['ФИО']));
        if (r['Имя клиента'] && looksPersonName(cleanFio(r['Имя клиента']))) push(res.names, cleanFio(r['Имя клиента']));
        if (r['Место работы']) push(res.workplaces, r['Место работы']);
        if (r['Дополнительная информация']) push(res.roles, r['Дополнительная информация']);
      }
    }
  } else {
    const txt = String(input || '');
    for (const n of core.findPhones(txt)) if (normPhone(n)) push(res.phones, n);
    for (let e of txt.match(EMAIL_RE) || []) { e = e.toLowerCase().replace(/\.+$/, ''); if (!COMMON_EMAIL.test(e)) push(res.emails, e); }
    for (const m of txt.matchAll(/ФИО[:\s]+([^\n,;]+)/gi)) if (looksPersonName(m[1].trim())) push(res.names, m[1].trim());
    for (const m of txt.matchAll(/@[A-Za-z][A-Za-z0-9_]{4,31}/g)) push(res.sources, m[0]);
  }
  res.phones = res.phones.filter(n => normPhone(n));
  return res;
}
function attachVoid(c, personName, report, reportUrl, date) {
  const r = report && typeof report === 'object' && report.records !== undefined ? report : parseVoidReport(report);
  let p = personName ? (c.people.find(x => nameKey(x) === normName(personName)) || c.people.find(x => samePerson(x.name, personName))) : null;
  if (!p && personName) { p = { name: personName, position: '', role: 'other', source: reportUrl || '', source_date: date || '', current: 'unclear', phone: '', email: '', whatsapp: '', telegram: '', linkedin: '', instagram: '', found_via: 'Void', confidence: 1, status: '', checked_date: '' }; c.people.push(p); }
  if (!p) return null;
  // при обратном поиске по номеру сам запрошенный номер не является личным номером человека
  const qd = String(r.query || '').replace(/\D/g, '');
  const personal = r.phones.filter(n => String(n).replace(/\D/g, '') !== qd || !qd);
  if (!p.phone && personal.length) { p.phone = personal[0]; p.contact_type = 'рабочий мобильный'; }
  if (!p.email && r.emails.length) { p.email = r.emails[0]; p.contact_type = p.contact_type || 'рабочий email'; }
  if (!p.email) { const tg = r.sources.find(s => s.startsWith('@')); if (tg) { p.telegram = tg.slice(1); p.contact_type = p.contact_type || 'мессенджер'; } }
  if (r.roles[0] && (!p.position || p.role === 'other')) p.position = r.roles[0].slice(0, 100);
  // номера из отчёта сохраняем и в карточке компании: пригодятся для обратного поиска и звонка
  c.phones = c.phones || [];
  for (const n of r.phones) {
    if (!c.phones.some(x => String(x.number || x).replace(/\D/g, '') === String(n).replace(/\D/g, ''))) {
      c.phones.push({ number: n, kind: core.kindOf(n), label: 'Void', source: reportUrl || '', source_date: date || '' });
    }
  }
  p.void = { report_url: reportUrl || '', date: date || '', phones: r.phones, emails: r.emails, names: r.names, workplaces: r.workplaces, records: r.records, query: r.query || '' };
  p.confidence = Math.min(3, Math.max(p.confidence || 1, r.phones.length ? 2 : 1));
  if (!String(p.source || '').includes(reportUrl || '__')) p.source = [p.source, reportUrl].filter(Boolean).join(' · ');
  p.checked_date = date || '';
  return p;
}
// Очередь для Void: люди без личного контакта, сначала самые важные роли
function voidQueue(companies) {
  const q = [];
  for (const c of companies) for (const p of c.people || []) {
    if (p.phone || p.email || p.telegram) continue;
    if (!TARGET.includes(p.role)) continue;
    if (!looksPersonName(p.name)) continue;
    q.push({ company: c.name, company_id: c.id || null, bin: c.bin || '', name: p.name, position: p.position || '', role: p.role, priority: TARGET.indexOf(p.role), queries: voidQueries(p, c), prompt: voidPrompt(p, c) });
  }
  return q.sort((a, b) => a.priority - b.priority);
}
// Обратный поиск по общему номеру компании: у кого нет ЛПР с личным контактом,
// пробиваем телефон/название компании в Void — оттуда часто всплывают имена сотрудников и их номера.
function voidCompanyPrompt(c) {
  const phones = (c.phones || []).slice(0, 3).map(p => p.number);
  return [
    'Найди людей из компании через @Voidtebot.',
    `Компания: ${c.name}${c.city ? ', ' + c.city : ''}${c.website ? ' — ' + c.website : ''}${phones.length ? '. Телефоны: ' + phones.join(', ') : ''}.`,
    'Запросы по порядку (первый, что даст результат):',
    ...phones.map((n, i) => `${i + 1}. [обратный поиск по номеру] ${String(n).replace('+', '')}`),
    `${phones.length + 1}. [название компании] ${c.name}${c.bin ? ' БИН ' + c.bin : ''}`,
    'Нужно: кто в компании отвечает за рекламу и маркетинг (маркетинг, PR, коммерческий директор, владелец) — ФИО, должность и личный мобильный/email. Если таких нет — напиши «не найдено».',
  ].join('\n');
}
function voidCompanyQueue(companies) {
  const q = [];
  for (const c of companies) {
    const ready = (c.people || []).some(p => TARGET.includes(p.role) && (p.phone || p.email || p.telegram));
    if (ready) continue;
    const phone = (c.phones || []).find(p => p.kind === 'mobile' || p.whatsapp) || (c.phones || [])[0];
    if (!phone && !c.name) continue;
    const phones = (c.phones || []).slice(0, 3).map(p => ({ label: 'обратный поиск по номеру компании', q: String(p.number).replace('+', '') }));
    q.push({ company: c.name, company_id: c.id || null, bin: c.bin || '', name: '', position: '', role: 'company',
      queries: [...phones, { label: 'название компании', q: c.name + (c.bin ? ' БИН ' + c.bin : '') }], prompt: voidCompanyPrompt(c) });
  }
  return q;
}

// ---------- 6. итог по компании: статус, уверенность, строка для базы ----------
const PHONE_RE_MOBILE = n => core.kindOf(n) === 'mobile';
function finalize(c, { today } = {}) {
  const date = today || new Date().toISOString().slice(0, 10);
  for (const p of c.people) {
    p.role = p.role && p.role !== 'other' ? p.role : core.roleOf(p.position || '');
    if (p.phone && !PHONE_RE_MOBILE(core.normalize(p.phone) || '')) { p.phone = ''; if (p.contact_type === 'рабочий мобильный') p.contact_type = ''; }
    p.contact_type = p.contact_type || (p.phone ? 'рабочий мобильный' : p.email ? 'рабочий email' : p.telegram ? 'мессенджер' : p.email_guess ? 'рабочий email (шаблон)' : '');
    if (!p.confidence) p.confidence = p.position && p.contact_type ? 2 : 1;
    p.status = p.phone ? 'готов для бота' : p.email || p.telegram ? 'готов для бота (email/мессенджер)' : p.email_guess ? 'готов для бота (email-гипотеза)' : 'только имя';
    p.checked_date = p.checked_date || date;
  }
  // сила контакта: мобильный > email/мессенджер > email-гипотеза > только имя
  const rank = p => (p.phone ? 3 : p.email || p.telegram ? 2 : p.email_guess ? 1 : 0);
  const cand = c.people.filter(p => TARGET.includes(p.role) && looksPersonName(p.name))
    .sort((a, b) => rank(b) - rank(a) || TARGET.indexOf(a.role) - TARGET.indexOf(b.role) || (b.confidence || 0) - (a.confidence || 0));
  const main = cand[0] || null;
  const companyMobile = (c.phones || []).find(p => p.kind === 'mobile') || (c.phones || []).find(p => p.whatsapp);
  let status, reason;
  if (main?.phone) { status = 'готов для бота'; reason = `ЛПР с рабочим мобильным: ${main.name}`; }
  else if (main && (main.email || main.telegram)) { status = 'готов для бота (email/мессенджер)'; reason = `ЛПР с email/мессенджером: ${main.name}`; }
  else if (main && main.email_guess) { status = 'готов для бота (email-гипотеза)'; reason = `ЛПР ${main.name}, личного номера нет; email по шаблону компании: ${main.email_guess} (проверить)`; }
  else if (main) { status = 'только имя'; reason = `ЛПР известен (${main.name}), личного контакта нет${companyMobile ? ' → маршрут через бота' : ''}${voidQueries(main, c).length ? ' → запрос в Void' : ''}`; }
  else if (companyMobile) { status = 'маршрут через бота'; reason = 'ЛПР не найден, есть общий мобильный компании'; }
  else { status = 'нет контакта'; reason = 'ЛПР не найден, мобильного номера компании нет'; }
  c.lpr = { status, reason, main_name: main?.name || '', main_role: main?.role || '', main_position: main?.position || '', main_phone: main?.phone || '', main_email: main?.email || '', main_email_guess: main?.email_guess || '',
    owner: 'Elevision', updated_at: date, ready: status.startsWith('готов') };
  return c.lpr;
}

// одна строка базы на человека
function toRows(c, { niche = '', today } = {}) {
  const date = today || new Date().toISOString().slice(0, 10);
  return (c.people || []).filter(p => TARGET.includes(p.role) || p.contact_type).map(p => [
    c.name, c.bin || '', niche || c.niche || '', p.name, p.position || '', core.ROLE_LABELS[p.role] || p.role || '',
    p.contact_type || 'общий номер', p.phone || p.email || p.telegram || p.email_guess || (c.phones?.[0]?.number ? core.pretty(c.phones[0].number) : ''),
    p.source || '', p.confidence || 1, p.checked_date || date, p.status || '',
  ].map(v => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim()).join(' | '));
}
function csv(companies, opts) {
  const head = 'компания | БИН | ниша | ФИО | должность | роль | тип контакта | контакт | источник | уверенность | дата | статус';
  return '\uFEFF' + [head, ...companies.flatMap(c => toRows(c, opts))].join('\n');
}

// Полная цепочка по компании (то, что вызывается после сбора компании)
async function research(http, c, { niche, area, maxPages = 18, maxArticles = 3, doNews = true, doHh = true, doTg = true, doLinkedin = true, doInstagram = true, linkedinKeys = {}, maxLinkedinQueries = 3, verifyEmail = false, timeout, siteBudget } = {}) {
  const log = {};
  log.site = await deepSite(http, c, { maxPages, timeout, budget: siteBudget });
  let igInfo = null;
  if (doInstagram && c.instagram) {
    try {
      const prof = await instagramMod.getProfile(c.instagram);
      igInfo = { username: c.instagram, found: !!prof };
      if (prof) {
        log.instagram = { username: prof.username, followers: prof.followers, email: prof.email, phone: prof.phone };
        if (prof.email && !c.emails.includes(prof.email)) c.emails.push(prof.email);
        if (prof.phone) {
          const n = core.normalize(prof.phone);
          if (n && !c.phones.some(x => core.normalize(x.number) === n)) c.phones.push({ number: n, kind: 'mobile' });
        }
        if (prof.website && !(c.social || []).includes(prof.website)) (c.social = c.social || []).push(prof.website);
        const fl = await instagramMod.followers(prof.id, 24).catch(() => []);
        for (const u of fl) {
          if (!u.full_name || !looksPersonName(u.full_name)) continue;
          mergePerson(c, {
            name: u.full_name, position: 'подписчик Instagram компании (должность уточнить)', role: 'other',
            instagram: 'https://instagram.com/' + u.username, source: 'https://instagram.com/' + prof.username,
            found_via: 'instagram', confidence: 1,
          });
          if (c.people.length > 60) break;
        }
      }
    } catch (e) { log.instagram = { error: e.message }; igInfo = { username: c.instagram, error: e.message }; }
  }
  if (doTg && log.site.tg?.length) {
    log.tg = [];
    for (const nm of log.site.tg.slice(0, 2)) log.tg.push(await telegramChannel(http, nm, c, { timeout }));
  }
  if (doHh) log.hh = await hhContacts(http, c, area, { timeout });
  // LinkedIn — раньше прессы: именно там ФИО и должности, а бюджет времени конечный
  if (doLinkedin) {
    try {
      log.linkedin = await linkedinMod.searchProfiles(http, c, { keys: linkedinKeys, maxQueries: maxLinkedinQueries, timeout });
      for (const p of log.linkedin.people || []) mergePerson(c, p);
    } catch (e) { log.linkedin = { error: e.message }; }
  }
  if (doNews) log.news = await newsSearch(http, c, { maxArticles, timeout });
  // рабочий email: MX домена + шаблон адреса по ФИО (гипотеза, уверенность 1)
  const em = await emailMod.enrich(c, { verify: verifyEmail, timeout }).catch(e => ({ error: e.message }));
  finalize(c, {});
  const names = c.people.filter(p => TARGET.includes(p.role) && looksPersonName(p.name));
  c.lpr_log = {
    site_pages: log.site.pages?.length || 0, site_people: log.site.people || 0, site_error: log.site.error || '',
    tg_channels: (log.tg || []).filter(t => t.posts).map(t => t.channel), tg_posts: (log.tg || []).reduce((a, t) => a + (t.posts || 0), 0), tg_people: (log.tg || []).reduce((a, t) => a + (t.people || 0), 0),
    news_queries: log.news?.queries?.length || 0, news_articles: log.news?.articles?.length || 0, news_people: log.news?.people || 0,
    hh_vacancies: log.hh?.vacancies?.length || 0, hh_people: log.hh?.people || 0,
    li_queries: log.linkedin?.log?.queries || 0, li_engine: log.linkedin?.log?.engine || '', li_found: log.linkedin?.log?.found || 0, li_people: log.linkedin?.people?.length || 0, li_company: log.linkedin?.log?.company_url || '',
    email_domain: em?.domain || '', email_mx: !!em?.mx, email_guesses: em?.guesses || 0, email_verified: em?.verified || 0,
    found_names: names.length, found_with_mobile: names.filter(p => p.phone).length,
    found_with_email: names.filter(p => p.email).length, found_email_guess: names.filter(p => p.email_guess && !p.email && !p.phone).length,
    void_queue: names.filter(p => !p.phone && !p.email && !p.email_guess).length,
    ig_handle: c.instagram || '', ig_found: !!(igInfo && igInfo.found), ig_followers: igInfo ? (igInfo.followers || 0) : 0, ig_error: (igInfo && igInfo.error) || '',
  };
  return c.lpr_log;
}

module.exports = { linkedin: linkedinMod, extractPeople, mergePerson, samePerson, sameText, stem, deepSite, newsSearch, hhContacts, telegramChannel, voidQueries, voidPrompt, voidQueue, voidCompanyPrompt, voidCompanyQueue, parseVoidReport, attachVoid,
  finalize, toRows, csv, research, _nameKey: nameKey, _looksPersonName: looksPersonName };
