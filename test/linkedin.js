'use strict';
const ROOT = require('path').join(__dirname, '..');
const core = require(ROOT + '/src/leads/core');
const li = require(ROOT + '/src/leads/linkedin');
const lpr = require(ROOT + '/src/leads/lpr');
const net = require(ROOT + '/src/leads/net');

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log('  ok', name); } else { fail++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };

// --- 1. разбор заголовков профилей
console.log('1. parseTitle');
{
  const a = li.parseTitle('Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn');
  ok(a && a.name === 'Айгерим Смагулова' && a.position === 'Директор по маркетингу' && a.company === 'BI Group', 'заголовок LinkedIn: имя, должность, компания', a);
  const b = li.parseTitle('Данияр Оспанов - Head of Marketing в BI Group | LinkedIn');
  ok(b && b.name === 'Данияр Оспанов' && b.position === 'Head of Marketing' && b.company === 'BI Group', 'должность «в компанию»', b);
  const c = li.parseTitle('Ержан Касымов | LinkedIn');
  ok(c && c.name === 'Ержан Касымов' && c.position === '', 'профиль без должности', c);
  ok(li.parseTitle('Менеджер по маркетингу — Айнур Алимова | LinkedIn')?.name === 'Айнур Алимова', 'должность перед именем');
  ok(li.parseTitle('LinkedIn: Алия Нурланова - SMM-менеджер - Clinic Ak | LinkedIn')?.name === 'Алия Нурланова', 'префикс LinkedIn');
  ok(li.parseTitle('BI Group | LinkedIn') === null, 'страница компании без человека');
}

// --- 2. разбор HTML выдачи и RSS
console.log('2. выдача');
{
  const html = `<html><body><div><a href="/url?q=https://kz.linkedin.com/in/aigerim-smagulova-123&amp;sa=D"><h3>Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn</h3></a><span>Алматы, Казахстан · BI Group</span></div>
  <div><a href="https://www.linkedin.com/in/ospanov/?trk=x"><h3>Данияр Оспанов - Менеджер по маркетингу - BI Group | LinkedIn</h3></a></div>
  <div><a href="https://www.linkedin.com/company/bi-group/"><h3>BI Group | LinkedIn</h3></a></div>
  <div><a href="https://bingroup.kz/team"><h3>Команда</h3></a></div></body></html>`;
  const res = li.extractResults(html, 'https://www.google.com/');
  ok(res.length === 3, 'только ссылки LinkedIn', res.map(r => r.url));
  ok(res.find(r => r.url === 'https://kz.linkedin.com/in/aigerim-smagulova-123'), 'google /url?q= распакован и параметры отброшены');
  ok(res.find(r => r.url === 'https://www.linkedin.com/in/ospanov'), 'профиль без ?trk');
  const rss = `<rss><channel><item><title>Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn</title><link>https://kz.linkedin.com/in/aigerim-smagulova-123</link><description>&lt;p&gt;BI Group, Алматы&lt;/p&gt;</description></item></channel></rss>`;
  const rr = li.parseRss(rss);
  ok(rr.length === 1 && rr[0].title.includes('Директор по маркетингу') && rr[0].snippet === 'BI Group, Алматы', 'RSS Bing разобран', rr);
}

// --- 3. проверка принадлежности компании
console.log('3. компания');
{
  const c = core.newCompany('BI Group', 'Алматы'); c.website = 'bingroup.kz';
  ok(li.mentionsCompany('BI Group, Алматы · BI Group', c), 'упоминание BI Group');
  ok(li.mentionsCompany('работает в bingroup.kz', c), 'упоминание по домену');
  ok(!li.mentionsCompany('Nurly Zhol Company', c), 'другая компания');
  const css = core.newCompany('Клиника Ак', 'Алматы');
  ok(!li.mentionsCompany('Dental City — стоматология', css), 'чужая клиника не совпадает');
}

// --- 4. полный поиск через SerpAPI (mock)
const serpJson = { organic_results: [
  { link: 'https://kz.linkedin.com/in/aigerim-smagulova-123?trk=pub', title: 'Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn', snippet: 'BI Group · Алматы' },
  { link: 'https://www.linkedin.com/in/aliya-nurlanova', title: 'Алия Нурланова - HR директор - BI Group | LinkedIn', snippet: 'BI Group' },
  { link: 'https://www.linkedin.com/in/daniyar-ospanov', title: 'Данияр Оспанов - PR-менеджер - BI Group | LinkedIn', snippet: 'BI Group' },
  { link: 'https://www.linkedin.com/in/serik-other', title: 'Серик Абилов - Директор по маркетингу - BI Group | LinkedIn', snippet: 'BI Group' },
  { link: 'https://www.linkedin.com/in/random-guy', title: 'Иван Петров - Маркетолог - Dental City | LinkedIn', snippet: 'Dental City' },
  { link: 'https://www.linkedin.com/company/bi-group/', title: 'BI Group | LinkedIn', snippet: '' },
  { link: 'https://bingroup.kz/about', title: 'О компании', snippet: '' },
] };

(async () => {
  console.log('4. SerpAPI');
  {
    const calls = [];
    const http = { async get(url, opts = {}) { calls.push(url + '?' + new URLSearchParams(opts.params || {}).toString()); if (url.includes('serpapi.com')) return serpJson; return ''; } };
    const c = core.newCompany('BI Group', 'Алматы'); c.website = 'bingroup.kz';
    const r = await li.searchProfiles(http, c, { keys: { serpapi: 'k' }, today: '2026-12-16' });
    ok(r.log.engine === 'serpapi', 'использован SerpAPI');
    ok(r.log.queries >= 2 && r.log.queries <= 3, 'число запросов в пределах maxQueries', r.log.queries);
    ok(r.log.company_url === 'https://www.linkedin.com/company/bi-group', 'ссылка на страницу компании', r.log.company_url);
    const names = r.people.map(p => p.name).sort();
    ok(names.includes('Айгерим Смагулова') && names.includes('Данияр Оспанов'), 'ЛПР найдены', names);
    ok(names.includes('Серик Абилов'), 'ЛПР найдено и по запросу «директор/CEO/PR»');
    ok(!names.includes('Алия Нурланова'), 'HR-директор не в целевом списке', names);
    ok(!names.includes('Иван Петров'), 'профиль другой компании не попал', names);
    const a = r.people.find(p => p.name === 'Айгерим Смагулова');
    ok(a.role === 'marketing' && a.linkedin === 'https://kz.linkedin.com/in/aigerim-smagulova-123' && a.confidence === 2 && a.found_via === 'LinkedIn' && a.source === a.linkedin, 'карточка человека', a);
    ok(r.people.find(p => p.name === 'Данияр Оспанов').role === 'pr', 'PR-менеджер');
    ok(r.people.every(p => p.confidence === 2), 'все совпали с компанией → уверенность 2', r.people.map(p => [p.name, p.confidence]));
    ok(calls.some(u => decodeURIComponent(u).replace(/\+/g, ' ').includes('site:linkedin.com/in "BI Group"')), 'первый запрос — site:linkedin.com/in + название', calls[0]);
  }

  console.log('5. бесплатный движок (Google пустой → Bing RSS)');
  {
    const html = `<html><body><a href="/url?q=https://www.linkedin.com/in/aigerim-s"><h3>Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn</h3></a></body></html>`;
    const rss = `<rss><channel><item><title>Айгерим Смагулова - Директор по маркетингу - BI Group | LinkedIn</title><link>https://kz.linkedin.com/in/aigerim-s</link><description>BI Group</description></item></channel></rss>`;
    const seen = [];
    const http = { async get(url, opts = {}) {
      seen.push(url);
      if (url.includes('google.com/search')) return '<html><body>no results here</body></html>';
      if (url.includes('bing.com/search')) return rss;
      return '';
    } };
    const c = core.newCompany('BI Group', 'Алматы');
    const r = await li.searchWeb(http, 'site:linkedin.com/in "BI Group" маркетинг', {});
    ok(r.engine === 'bing' && r.results.length === 1 && r.results[0].url === 'https://kz.linkedin.com/in/aigerim-s', 'нашёл через Bing RSS после пустого Google', r);
    ok(seen.length === 2, 'остановился на первом движке с профилями', seen.length);
  }

  console.log('6. встроено в research');
  {
    const page = `<html><head><title>BI Group</title></head><body><p>BI Group, Алматы. +7 727 200 00 00 info@bingroup.kz</p><a href="/about">О компании</a></body></html>`;
    const fetchImpl = async (url) => {
      const u = new URL(url);
      if (u.host === 'apisera' || u.host === 'serpapi.com') return new Response(JSON.stringify(serpJson), { status: 200, headers: { 'content-type': 'application/json' } });
      if (u.host === 'bingroup.kz' && u.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { status: 200, headers: { 'content-type': 'text/plain' } });
      if (u.host === 'bingroup.kz') return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response('no', { status: 404, headers: { 'content-type': 'text/plain' } });
    };
    const http = new net.Http({ delayMs: 0, fetchImpl });
    const c = core.newCompany('BI Group', 'Алматы'); c.website = 'bingroup.kz';
    c.phones.push(core.makePhone('+7 727 200 00 00', 'сайт', 'https://bingroup.kz/'));
    const log = await lpr.research(http, c, { linkedinKeys: { serpapi: 'k' } });
    ok(log.li_people >= 3, 'research: люди из LinkedIn в логе', log);
    ok(c.people.some(p => p.name === 'Айгерим Смагулова' && p.found_via === 'LinkedIn' && p.role === 'marketing'), 'research: человек добавлен в компанию', c.people.map(p => p.name));
    ok(c.lpr.main_name === 'Айгерим Смагулова', 'главный ЛПР выбран из LinkedIn (маркетинг)', c.lpr);
    const q = lpr.voidQueue([c]);
    ok(q.some(x => x.name === 'Айгерим Смагулова' && x.queries[0].q.includes('linkedin')), 'LinkedIn-профиль ведёт в очередь Void', q[0]);
    ok(c.people.find(p => p.name === 'Айгерим Смагулова').linkedin === 'https://kz.linkedin.com/in/aigerim-smagulova-123', 'ссылка на профиль сохранена');
  }

  console.log(fail ? `\nFAILED ${fail}, passed ${pass}` : `\nall ${pass} ok`);
  process.exit(fail ? 1 : 0);
})();
