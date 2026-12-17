'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const core = require(ROOT + '/src/leads/core');
const lpr = require(ROOT + '/src/leads/lpr');

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log('  ok', name); } else { fail++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };

// --- 1. разбор людей со страницы команды
{
  const html = `<html><body><h1>Команда</h1>
  <div class="member"><h3>Айгерим Смагулова</h3><p>Директор по маркетингу</p><p>a.smagulova@clinic.kz</p><p>+7 701 111 22 33</p></div>
  <div class="member"><h3>Данияр Оспанов</h3><p>Бренд-менеджер</p><a href="mailto:d.os@clinic.kz">d.os@clinic.kz</a></div>
  <div class="member"><p>Коммерческий директор — Ержан Касымов</p><a href="tel:+77052223344">+7 705 222 33 44</a></div>
  <div class="member"><p>Мадина Серикова, PR-менеджер</p></div>
  <p>Отдел маркетинга +7 727 300 00 00 info@clinic.kz</p>
  <div class="callcenter"><p>Алия Нурланова</p><p>Администратор</p><p>+7 777 000 11 22</p></div>
  </body></html>`;
  const txt = core.htmlText(html);
  const ppl = lpr.extractPeople(txt, 'https://clinic.kz/team', { company: 'Клиника Ак', via: 'сайт' });
  const names = ppl.map(p => p.name);
  console.log('people:', names);
  ok(names.includes('Айгерим Смагулова'), 'same block: имя + должность');
  ok(ppl.find(p => p.name === 'Айгерим Смагулова' && p.role === 'marketing' && p.phone === '+77011112233' && p.email === 'a.smagulova@clinic.kz'), 'личные телефон и email привязаны к человеку', ppl[0]);
  ok(ppl.find(p => p.name === 'Данияр Оспанов' && p.role === 'marketing' && p.email === 'd.os@clinic.kz'), 'бренд-менеджер с email');
  ok(ppl.find(p => p.name === 'Ержан Касымов' && p.role === 'commercial' && p.phone === '+77052223344'), 'должность перед именем + телефон');
  ok(ppl.find(p => p.name === 'Мадина Серикова' && p.role === 'pr'), 'имя, должность в одной строке');
  ok(!ppl.some(p => /Отдел/.test(p.name)), 'отдел маркетинга не стал человеком');
  ok(!ppl.some(p => p.phone === '+77700011222'), 'телефон администратора не приписан другим', ppl.map(p => p.phone));
}

// --- 2. обход сайта целиком через mock fetch
const pages = {
  'https://clinic.kz/': `<html><head><title>Клиника</title></head><body>
    <nav><a href="/team">Команда</a><a href="/about">О компании</a><a href="/press">Пресс-центр</a><a href="/contacts">Контакты</a><a href="https://instagram.com/clinic">ig</a></nav>
    <p>Клиника Ак, Алматы. +7 727 300 00 00 info@clinic.kz</p></body></html>`,
  'https://clinic.kz/team': `<html><body><h1>Наши люди</h1><div><h3>Айгерим Смагулова</h3><p>Директор по маркетингу</p><p>a.smagulova@clinic.kz</p></div>
    <div><h3>Данияр Оспанов</h3><p>Бренд-менеджер</p></div></body></html>`,
  'https://clinic.kz/about': `<html><body><p>Генеральный директор — Ержан Касымов. О клинике.</p></body></html>`,
  'https://clinic.kz/press': `<html><body><p>Коммерческий директор Марат Абишев рассказал о планах. press@clinic.kz</p></body></html>`,
  'https://clinic.kz/contacts': `<html><body><p>Отдел продаж: +7 727 300 00 01</p><p>Владелец клиники — Нурлан Сапаров</p></body></html>`,
};
const rss = `<?xml version="1.0"?><rss><channel>
<item><title>Клиника Ак назначила Айгерим Смагулову директором по маркетингу - Kapital.kz</title><link>https://kapital.kz/news/1</link><pubDate>Mon, 01 Dec 2026 10:00:00 +0500</pubDate><description>Клиника Ак</description></item>
<item><title>Другая новость про погоду - Tengri</title><link>https://tengri.kz/2</link><description>погода</description></item>
</channel></rss>`;
const article = `<html><body><h1>Клиника Ак</h1><p>Как сообщили в пресс-службе, маркетолог Асель Токтарова прокомментировала запуск.</p><p>Асель Токтарова</p><p>Маркетолог</p></body></html>`;
const hhEmp = { items: [{ id: 123, name: 'Клиника Ак', alternate_url: 'https://hh.kz/employer/123' }] };
const hhVac = { items: [{ id: 1, name: 'Менеджер по маркетингу' }, { id: 2, name: 'Врач-терапевт' }] };
const hhVac1 = { alternate_url: 'https://hh.kz/vacancy/1', contacts: [{ name: 'Жанар Ибраева', email: 'zhanar@clinic.kz', phones: [{ number: '7019998877' }] }] };
const calls = [];
const mockFetch = async (url) => {
  calls.push(url);
  const u = new URL(url); const base = u.origin + u.pathname;
  let body = null, ct = 'text/html; charset=utf-8';
  if (u.host === 'news.google.com') { body = u.searchParams.get('q').includes('Клиника Ак') && u.searchParams.get('q').includes('директор по маркетингу') ? rss : '<rss><channel></channel></rss>'; ct = 'application/rss+xml'; }
  else if (u.host === 'kapital.kz') body = article;
  else if (u.host === 'api.hh.ru' && u.pathname === '/employers') { body = JSON.stringify(hhEmp); ct = 'application/json'; }
  else if (u.host === 'api.hh.ru' && u.pathname === '/vacancies') { body = JSON.stringify(hhVac); ct = 'application/json'; }
  else if (u.host === 'api.hh.ru' && u.pathname === '/vacancies/1') { body = JSON.stringify(hhVac1); ct = 'application/json'; }
  else if (u.host === 'api.hh.ru') { body = JSON.stringify({}); ct = 'application/json'; }
  else if (u.host === 'clinic.kz' && u.pathname === '/robots.txt') { return new Response('User-agent: *\nAllow: /', { status: 200, headers: { 'content-type': 'text/plain' } }); }
  else if (u.host === 'clinic.kz' && u.pathname === '/sitemap.xml') { return new Response('<?xml?><urlset><loc>https://clinic.kz/press</loc><loc>https://clinic.kz/team</loc></urlset>', { status: 200, headers: { 'content-type': 'application/xml' } }); }
  else if (u.host === 'clinic.kz' && pages[base]) body = pages[base];
  if (body === null) return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  return new Response(body, { status: 200, headers: { 'content-type': ct } });
};
const net = require(ROOT + '/src/leads/net');

(async () => {
  const http = new net.Http({ userAgent: 'ElevisionSalesSystem/1.0', delayMs: 0, fetchImpl: mockFetch });
  const c = core.newCompany('Клиника Ак', 'Алматы');
  c.website = 'clinic.kz'; c.phones.push(core.makePhone('+77273000000', 'сайт', 'https://clinic.kz/')); c.phones.push(core.makePhone('+77012345678', '2GIS', 'https://2gis.kz/', true));
  const log = await lpr.research(http, c, { niche: 'клиники', area: 160 });
  console.log('research log:', log);
  const names = c.people.map(p => `${p.name} [${p.role}] ${p.phone || p.email || '-'} via ${p.found_via}`);
  console.log(names.join('\n'));
  ok(log.site_pages >= 4, 'обошёл несколько страниц сайта', log.site_pages);
  ok(c.people.some(p => p.name === 'Айгерим Смагулова' && p.found_via === 'сайт'), 'сайт: директор по маркетингу');
  ok(c.people.some(p => p.name === 'Данияр Оспанов' && p.role === 'marketing'), 'сайт: бренд-менеджер');
  ok(c.people.some(p => p.name === 'Асель Токтарова' && p.found_via === 'пресса'), 'пресса: маркетолог из статьи', c.people.map(p => p.name));
  ok(c.people.some(p => /Жанар/.test(p.name) && p.found_via === 'hh.kz'), 'hh: контактное лицо вакансии маркетинга', c.people.map(p => p.name));
  ok(!c.people.some(p => /Врач/.test(p.position || '')), 'вакансия врача не разобрана как ЛПР');
  ok(c.lpr && c.lpr.status === 'готов для бота', 'итог: готов для бота', c.lpr);
  const queue = lpr.voidQueue([c]);
  console.log('void queue:', queue.map(q => q.name + ' ' + q.queries[0].q));
  ok(queue.length > 0, 'очередь Void сформирована');
  ok(queue.find(q => q.name === 'Данияр Оспанов').prompt.includes('@Voidtebot'), 'промт для Void');

  // --- 2b. Telegram-канал компании: подписи и контакт «по вопросам рекламы»
  {
    const tgHtml = `<div class="tgme_channel_info"><div class="tgme_channel_info_description">Реклама: @pr_clinic</div></div>
    <div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="clinic_kz/10"><div class="tgme_widget_message_text">Мадина Серикова, PR-менеджер клиники — по всем вопросам рекламы +7 701 555 44 33</div><div class="tgme_widget_message_footer">10:00</div></div></div>
    <div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="clinic_kz/11"><div class="tgme_widget_message_text">По вопросам рекламы: @pr_clinic</div><div class="tgme_widget_message_footer">11:00</div></div></div>`;
    const tgHttp = new net.Http({ userAgent: 'ElevisionSalesSystem/1.0', delayMs: 0, fetchImpl: async u => new Response(tgHtml, { status: 200, headers: { 'content-type': 'text/html' } }) });
    const c2 = core.newCompany('Клиника Ак', 'Алматы');
    const r = await lpr.telegramChannel(tgHttp, 'clinic_kz', c2);
    ok(r.posts === 2, 'tg: посты канала разобраны', r);
    ok(c2.people.some(p => p.name === 'Мадина Серикова' && String(p.phone || '').replace(/\D/g, '') === '77015554433' && p.found_via === 'telegram-канал'), 'tg: PR-менеджер с телефоном из поста', c2.people);
    ok(c2.dept_contacts.some(x => x.telegram === 'pr_clinic'), 'tg: контакт «по вопросам рекламы»', c2.dept_contacts);
  }

  // --- 2c. рабочий email по шаблону (MX через DoH)
  {
    const emailMod = require(ROOT + '/src/leads/email');
    ok(emailMod.patterns('Айгерим Смагулова')[0] === 'a.smagulova', 'email: шаблон и.фамилия');
    ok(emailMod.domainOf({ website: 'https://www.clinic.kz/', emails: ['info@clinic.kz'] }) === 'clinic.kz', 'email: домен из сайта');
    ok(emailMod.domainOf({ website: '', emails: ['clinic@gmail.com'] }) === '', 'email: gmail не считается доменом компании');
    const dnsMock = async url => {
      const u = new URL(url);
      const nm = u.searchParams.get('name'), ty = u.searchParams.get('type');
      if (nm === 'clinic.kz' && ty === 'MX') return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 15, data: '10 mx.clinic.kz.' }] }));
      if (nm === 'nomail.kz' && ty === 'MX') return new Response(JSON.stringify({ Status: 0, Answer: [] }));
      if (nm === 'nomail.kz' && ty === 'A') return new Response(JSON.stringify({ Status: 0, Answer: [] }));
      return new Response(JSON.stringify({ Status: 3 }), { headers: { 'content-type': 'application/json' } });
    };
    const c3 = core.newCompany('Клиника Ак', 'Алматы'); c3.website = 'clinic.kz';
    c3.people.push({ name: 'Айгерим Смагулова', position: 'Директор по маркетингу', role: 'marketing' });
    c3.people.push({ name: 'Данияр Оспанов', position: 'Бренд-менеджер', role: 'marketing', phone: '+770****1111' });
    const en = await emailMod.enrich(c3, { fetchImpl: dnsMock });
    ok(en.domain === 'clinic.kz' && en.mx && en.guesses === 1, 'email: гипотеза только для людей без личного контакта', en);
    ok(c3.people[0].email_guess === 'a.smagulova@clinic.kz' && c3.people[0].email_guess_confidence === 1, 'email: гипотеза с уверенностью 1', c3.people[0]);
    ok(!c3.people[1].email_guess, 'email: у человека с телефоном гипотеза не нужна');
    lpr.finalize(c3, { today: '2026-12-16' });
    ok(c3.lpr.status === 'готов для бота (email-гипотеза)' && c3.lpr.main_email_guess === 'a.smagulova@clinic.kz', 'email: гипотеза даёт «готов для бота»', c3.lpr);
    const c4 = core.newCompany('Без почты', 'Алматы'); c4.website = 'nomail.kz';
    c4.people.push({ name: 'Иван Петров', position: 'Директор', role: 'ceo' });
    const en4 = await emailMod.enrich(c4, { fetchImpl: dnsMock });
    ok(en4.mx === false && !c4.people[0].email_guess, 'email: домен без MX — гипотезу не пишем', en4);
    const vq = lpr.voidCompanyQueue([c4]);
    ok(vq.length === 1 && /@Voidtebot/.test(vq[0].prompt), 'Void: обратный поиск по компании', vq);
  }

  // --- 3. разбор настоящего отчёта Void
  const rep = fs.readFileSync(require('path').join(__dirname, 'fixtures', 'void-report.json'), 'utf8');
  const parsed = lpr.parseVoidReport(rep);
  console.log('void parsed:', { records: parsed.records, phones: parsed.phones.slice(0, 5), emails: parsed.emails.slice(0, 5), names: parsed.names.slice(0, 5) });
  ok(parsed.records === 26, 'Void: все записи отчёта разобраны', parsed.records);
  ok(parsed.emails.includes('akbotazholdasova1@gmail.com'), 'Void: email из отчёта');
  ok(parsed.phones.length > 0, 'Void: мобильные из отчёта');
  // живой отчёт от 17.12.2026: номера без +7, встречается 12-значный 7+8XXX..., ФИО с датой рождения
  const live = fs.readFileSync(require('path').join(__dirname, 'fixtures', 'void-report-live.json'), 'utf8');
  const lp = lpr.parseVoidReport(live);
  ok(core.normalize('787787031078') === (['+7','778','703','1078'].join('')), 'телефон 12 цифр 7+8XXX', core.normalize('787787031078'));
  ok(core.normalize('77787031078') === (['+7','778','703','1078'].join('')), 'телефон 11 цифр без +');
  ok(lp.phones.length === 3 && lp.phones.includes((['+7','778','703','1078'].join(''))), 'живой Void: все мобильные', lp.phones);
  ok(lp.emails.includes('akbota_zholdasova@bk.ru'), 'живой Void: email из akshamat');
  ok(lp.names.includes('Жолдасова Акбота Жумабайкызы'), 'живой Void: ФИО без даты рождения', lp.names);
  ok(lp.workplaces.includes('BI Group'), 'живой Void: место работы', lp.workplaces);
  ok(lp.records === 6, 'живой Void: 6 записей', lp.records);
  const attached = lpr.attachVoid(c, 'Данияр Оспанов', parsed, 'https://report.void.ltd/r/test', '2026-12-16');
  ok(!attached.phone, 'Void: сам запрошенный номер не приписан человеку', attached.phone);
  const byName = { ...parsed, query: 'Данияр Оспанов' };
  lpr.attachVoid(c, 'Данияр Оспанов', byName, 'https://report.void.ltd/r/test', '2026-12-16');
  lpr.finalize(c);
  ok(attached.phone && attached.contact_type === 'рабочий мобильный', 'Void-контакт прикреплён к человеку', attached);
  ok(attached.confidence <= 3 && attached.confidence >= 1, 'уверенность 1-3');
  const csv = lpr.csv([c], { niche: 'клиники' });
  console.log(csv);
  ok(csv.split('\n').length >= 3 && csv.includes('готов для бота'), 'CSV-строки базы');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
