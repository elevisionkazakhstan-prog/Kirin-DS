// Проверки поиска клиентов и связки с ботом: node test/leads.js
// Сеть не нужна: карты и сайты подменены, бот в песочнице, ИИ в демо-режиме.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'evleads-'));
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'evleadsm-'));
for (const k of ['WA_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GREEN_ID_INSTANCE', 'GREEN_API_TOKEN', 'TWOGIS_API_KEY', 'GOOGLE_PLACES_API_KEY', 'ADMIN_PASSWORD']) delete process.env[k];
process.env.ADMIN_PASSWORD = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };

const core = require('../src/leads/core');
const net = require('../src/leads/net');
const NICHES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'niches.json'), 'utf8'));

(async () => {
  // ---------- телефоны ----------
  ok(core.normalize('+7 (701) 736-03-60') === '+77017360360' && core.normalize('8 727 345 00 00') === '+77273450000', 'номера приводятся к +7…');
  ok(core.kindOf('+77017360360') === 'mobile' && core.kindOf('+77273450000') === 'landline' && core.kindOf('+78000700909') === 'tollfree' && core.kindOf('700') === 'short', 'мобильный, городской, 8-800 и короткий различаются');

  // ---------- разбор сайта ----------
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'site_contacts.html'), 'utf8');
  const c = core.newCompany('Example', 'Алматы');
  const links = core.parsePage(html, 'https://example.kz/', c);
  const nums = Object.fromEntries(c.phones.map(p => [p.number, p.kind]));
  ok(nums['+77273450000'] === 'landline' && nums['+77473450000'] === 'mobile' && '+77017360360' in nums, 'с сайта взяты городской, мобильный и WhatsApp');
  ok(c.emails.includes('press@example.kz') && c.emails.includes('sales@example.kz') && c.bin === '160140021837' && c.instagram === 'example_official', 'почта, БИН и Instagram с сайта');
  const names = Object.fromEntries(c.people.map(p => [p.name, core.roleOf(p.position)]));
  ok(names['Айгерим Садыкова'] === 'marketing' && names['Ержан Нурланов'] === 'commercial', 'люди с сайта и их роли: маркетинг, коммерческий директор');
  ok(c.signals.some(s => s.text.includes('Meta Pixel')), 'найден пиксель Meta: компания уже покупает рекламу');
  ok(links.includes('https://example.kz/kontakty'), 'ссылка на страницу контактов того же сайта');

  // ---------- размер, бюджет, оценка ----------
  ok(JSON.stringify(net.parseSize('Малые предприятия (<= 5)')) === '[1,5]' && JSON.stringify(net.parseSize('Средние предприятия (> 100 и <= 150)')) === '[101,150]', 'размер компании из реестра stat.gov');
  const x = core.newCompany('X'); x.units = 5; x.premium = true; x.signals.push({ kind: 'ads_pixel', text: 'Meta Pixel' });
  const b = core.estimateBudget(x, NICHES.developers);
  ok(b.low_mln === Math.round(5 * 40 * 1.44 * 10) / 10 && b.level === 'очень высокий', 'бюджет: 5 проектов × 40 млн, премиум и пиксель → очень высокий');
  x.budget = b; core.score(x, NICHES.developers, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'leads.json'), 'utf8')).scoring);
  ok(['A', 'B'].includes(x.grade), 'компания с большим бюджетом получает класс A или B');

  // ---------- карточка ЛПР ----------
  const z = core.newCompany('Z'); core.addPhone(z, core.makePhone('+7 701 111 22 33', 'WhatsApp', '', true));
  z.people = [['Иван Петров', 'Финансовый директор'], ['Анна Ли', 'Директор по закупкам'], ['Сергей Ким', 'Основатель'], ['Мария Ос', 'Руководитель отдела маркетинга']]
    .map(([name, position]) => ({ name, position, role: '', current: 'likely', source: '' }));
  z.dept_contacts = [{ dept: 'pr', value: 'press@z.kz' }];
  const card = core.card(z, NICHES.developers), roles = Object.fromEntries(card.roles.map(r => [r.role, r]));
  ok(card.main.name === 'Мария Ос', 'главный ЛПР: маркетинг, а не закупки или финансы');
  ok(roles.finance.people[0].name === 'Иван Петров' && roles.procurement.people[0].name === 'Анна Ли' && card.roles.length === 8, 'восемь ключевых ролей разложены по местам');
  ok(roles.marketer.search.LinkedIn.startsWith('https://'), 'для пустой роли есть ссылки поиска');
  ok(JSON.stringify(card.route.slice(0, 2).map(s => s.kind)) === '["dept","whatsapp"]', 'путь к ЛПР: сначала отдел PR, потом бот на номер компании');
  const t = core.botTarget(z, card);
  ok(t.kind === 'company' && t.phone === '+77011112233' && /contact_of_dm/.test(t.note) && /Мария Ос/.test(t.note), 'бот пишет на номер компании с задачей узнать контакт ЛПР');
  z.people[3].phone = '+7 705 999 88 77';
  const t2 = core.botTarget(z, core.card(z, NICHES.developers));
  ok(t2.kind === 'lpr' && t2.phone === '+77059998877' && t2.name === 'Мария Ос', 'если мобильный ЛПР опубликован, бот пишет прямо ему');

  // ---------- сервер ----------
  const { db, setSetting, getSetting } = require('../src/db');
  const leads = require('../src/leads');
  const { app, tick } = require('../src/server');
  setSetting('schedule', { ...getSetting('schedule'), send_days: [1, 2, 3, 4, 5, 6, 7], send_from: '00:00', send_to: '23:59', reply_from: '00:00', reply_to: '23:59', reply_delay_min: 0, reply_delay_max: 0, typing_ms_per_char: 1, gap_between_sends_sec: 0 });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}/api`;
  const call = async (p, method = 'GET', body) => { const r = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const waitSearch = async id => { for (let i = 0; i < 100; i++) { const s = await call('/leads/search/' + id); if (s.status !== 'running') return s; await sleep(100); } throw new Error('поиск завис'); };

  const meta = await call('/leads/meta');
  ok(meta.niches.length === 7 && meta.cities.includes('Алматы') && meta.settings.autopilot === false && !meta.settings.has_twogis, 'панель видит 7 ниш, города; автопилот по умолчанию выключен');

  // ---------- поиск по картам с подменённой сетью ----------
  const site = html;
  const fake = async (url) => {
    const u = String(url);
    const json = o => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.includes('catalog.api.2gis.com')) {
      if (!/page=1\b/.test(u)) return json({ meta: { code: 200 }, result: { items: [] } });
      return json({ meta: { code: 200 }, result: { items: [
        { id: '701_1', name: 'Example Development', address_name: 'Абая 1', org: { name: 'Example Development', branch_count: 3 }, reviews: { general_rating: 4.7, general_review_count: 120 },
          contact_groups: [{ contacts: [{ type: 'phone', value: '+77473450000', comment: 'отдел продаж' }, { type: 'website', value: 'https://example.kz', text: 'https://example.kz' }] }] },
        { id: '702_1', name: 'Только Городской', org: { name: 'Только Городской' }, contact_groups: [{ contacts: [{ type: 'phone', value: '+77272000000' }] }] },
      ] } });
    }
    if (u.includes('overpass') || u.includes('nominatim')) return json({ elements: [] });
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /', { status: 200 });
    if (u.startsWith('https://example.kz')) return new Response(site, { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response('', { status: 404 });
  };
  leads._http = new net.Http({ userAgent: 'test', delayMs: 0, fetchImpl: fake });
  await call('/leads/settings', 'PUT', { twogis_key: 'TESTKEY1234' });
  ok((await call('/leads/settings')).twogis_tail === '••••1234', 'ключ 2GIS сохраняется и показывается скрытым');
  const s1 = await waitSearch((await call('/leads/search', 'POST', { niche: 'developers', city: 'Алматы', limit: 10 })).id);
  ok(s1.status === 'done' && s1.found_n === 2, 'поиск по 2GIS прошёл: 2 компании');
  const ex = leads.list({ q: 'Example' })[0];
  const exCard = await call('/leads/' + ex.id);
  ok(exCard.card.main?.name === 'Айгерим Садыкова' && exCard.bin === '160140021837', 'сайт компании изучен: найден маркетолог и БИН');
  ok(exCard.bot_target.phone === '+77473450000' || exCard.bot_target.phone === '+77017360360', 'для бота выбран мобильный номер');
  ok(leads.list({ q: 'Городской' })[0].bot_phone === null, 'у компании только с городским номером бот не пишет');
  delete leads._http;
  db.prepare('DELETE FROM leads').run();

  // ---------- пример: застройщики Алматы → бот → встреча ----------
  const s2 = await waitSearch((await call('/leads/search', 'POST', { demo: true })).id);
  const all = await call('/leads');
  ok(s2.status === 'done' && all.summary.total === 17 && all.summary.ready === 7, 'пример: 17 застройщиков, 7 готовы для бота');
  ok(all.rows.find(r => /Kusto/i.test(r.name))?.excluded, 'партнёр (наш ЖК) исключён и боту не уйдёт');
  const pv = await call('/leads/to-bot/preview', 'POST', { niche: 'developers' });
  ok(pv.n === 7 && pv.company + pv.lpr === 7, 'перед передачей видно, кому и сколько бот напишет');

  ok(!db.prepare('SELECT COUNT(*) n FROM contacts').get().n, 'пока не нажали «Передать боту», бот никому не пишет');
  const sent = await call('/leads/to-bot', 'POST', { niche: 'developers', start: true, scenario: 'sales', daily_limit: 25 });
  ok(sent.added === 7 && /Поиск клиентов/.test(sent.campaign_name), 'передано боту 7 контактов, рассылка запущена');
  const camp = db.prepare(`SELECT * FROM campaigns WHERE status = 'running'`).get();
  ok(camp && camp.scenario === 'sales', 'рассылка идёт по сценарию «Продажа рекламы»');
  const contacts = db.prepare('SELECT * FROM contacts').all();
  ok(contacts.every(x => x.campaign_id === camp.id || x.list_id === camp.list_id), 'контакты в базе рассылки');
  ok(contacts.every(x => x.note && x.company && x.segment === 'Недвижимость') && contacts.some(x => /это не ЛПР/.test(x.note)), 'у каждого контакта заметка для бота: общий номер или лично ЛПР');
  const { buildSystemPrompt } = require('../src/prompt');
  const shared = contacts.find(x => /это не ЛПР/.test(x.note));
  ok(buildSystemPrompt({ contact: shared, slots: [], scenarioKey: 'sales' }).includes('вежливо узнать, кто отвечает за рекламу'), 'заметка доходит до ИИ: на общем номере бот узнаёт ЛПР');
  const again = await call('/leads/to-bot/preview', 'POST', { niche: 'developers' });
  ok(again.n === 0, 'повторно те же компании боту не передаются');

  for (let i = 0; i < 8; i++) { await tick(); await sleep(300); }
  const outMsgs = db.prepare(`SELECT m.*, c.phone FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.direction = 'out'`).all();
  ok(outMsgs.length >= 1 && /Elevision/.test(outMsgs[0].text) && /обсудить/.test(outMsgs[0].text), 'бот написал первым: представился и спросил, с кем обсудить рекламу');
  const rowsAfter = (await call('/leads?bot=sent')).rows;
  ok(rowsAfter.length === 7 && rowsAfter.some(r => r.bot_stage === 'contacted'), 'в таблице видно, кому бот уже написал');

  // сотрудник компании дал номер маркетолога → бот пишет ЛПР
  const first = rowsAfter.find(r => r.bot_stage === 'contacted');
  const cRow = db.prepare('SELECT * FROM contacts WHERE id = ?').get(first.contact_id);
  db.prepare('UPDATE contacts SET fields = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(cRow.fields || '{}'), contact_of_dm: 'Дана, маркетолог, +7 777 123 45 67' }), cRow.id);
  ok(leads.autoFollowDm() === 0, 'без автопилота номер ЛПР сам в рассылку не попадает');
  const card1 = await call('/leads/' + first.id);
  ok(card1.bot.contact_of_dm.includes('+7 777'), 'в карточке видно: бот узнал контакт ЛПР');
  const f = await call(`/leads/${first.id}/follow-dm`, 'POST');
  const dm = db.prepare('SELECT * FROM contacts WHERE id = ?').get(f.contact_id);
  ok(dm && dm.phone === '77771234567' && dm.name === 'Дана' && dm.stage === 'new', 'по кнопке «Написать ЛПР» Дана добавлена в базу бота');
  const dmCamp = db.prepare(`SELECT * FROM campaigns WHERE list_id = ? AND status = 'running'`).get(dm.list_id);
  ok(dmCamp && dmCamp.name.startsWith('ЛПР от бота'), 'для ЛПР своя рассылка «ЛПР от бота»');
  const dmFirst = () => db.prepare(`SELECT text FROM messages WHERE contact_id = ? AND direction = 'out' ORDER BY id LIMIT 1`).get(dm.id);
  for (let i = 0; i < 30 && !dmFirst(); i++) { await tick(); await sleep(1050); } // в песочнице не чаще раза в секунду, очередь общая
  const dmMsg = dmFirst();
  ok(dmMsg && /Дана/.test(dmMsg.text) && /коллега/.test(dmMsg.text) && !/с кем/.test(dmMsg.text), 'бот пишет Дане: «коллега подсказал, что рекламой занимаетесь вы», без вопроса «с кем обсудить»');
  ok((await call('/leads/' + first.id)).dm_contact.id === dm.id, 'карточка компании связана с контактом ЛПР');
  const emp = db.prepare('SELECT * FROM contacts WHERE id = ?').get(cRow.id);
  ok(emp.next_touch_at === null && emp.stage === 'nurture' && /больше не писать/.test(emp.note), 'сотрудника, который дал контакт, бот больше не дожимает');
  ok((await call('/leads?bot=sent')).rows.find(r => r.id === first.id).dm_stage === 'contacted', 'в таблице статус уже по ЛПР: бот ему написал');
  ok(/коллега подсказал/.test(dm.note || ''), 'бот знает, откуда контакт ЛПР, и может сослаться на коллегу');

  // автопилот: следующий поиск сам уходит боту
  await call('/leads/settings', 'PUT', { autopilot: true });
  db.prepare('UPDATE leads SET contact_id = NULL WHERE id = (SELECT id FROM leads WHERE bot_phone IS NOT NULL AND contact_id IS NOT NULL ORDER BY id DESC LIMIT 1)').run();
  const before = db.prepare('SELECT COUNT(*) n FROM leads WHERE contact_id IS NOT NULL').get().n;
  const s3 = await waitSearch((await call('/leads/search', 'POST', { demo: true })).id);
  ok(s3.status === 'done' && /Автопилот/.test(s3.log), 'автопилот: после поиска компании сами переданы боту');
  ok(db.prepare('SELECT COUNT(*) n FROM leads WHERE contact_id IS NOT NULL').get().n >= before, 'новые компании связаны с ботом');
  ok(db.prepare(`SELECT COUNT(*) n FROM campaigns WHERE status = 'running' AND name LIKE 'Поиск клиентов%'`).get().n === 1, 'автопилот пишет в ту же рассылку, без дублей');

  const csv = await (await fetch(base + '/leads/export.csv')).text();
  ok(csv.includes('Главный ЛПР') && csv.includes('BI Group'), 'выгрузка в Excel работает');
  srv.close();
  console.log(`\nПоиск клиентов: ${passed} проверок пройдено`);
  process.exit(0);
})().catch(e => { console.error('✗', e.message); console.error(e.stack); process.exit(1); });
