// Проверки версии 2: сценарии (черновик → одобрить), база знаний, шаги, подсказки, живой поток
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), zlib = require('zlib');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'evv2-'));
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'evv2m-'));
for (const k of ['WA_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GREEN_ID_INSTANCE', 'GREEN_API_TOKEN']) delete process.env[k];
const { db, bus } = require('../src/db');
const scenarios = require('../src/scenarios');
const kb = require('../src/kb');
const engine = require('../src/engine');
const brain = require('../src/brain');
const { buildSystemPrompt } = require('../src/prompt');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };

(async () => {
  const list = scenarios.list();
  ok(list.length === 4 && list.every(s => s.status === 'live'), 'четыре стартовых сценария в работе');
  const sales = scenarios.get('sales');
  ok(sales.steps.length === 6 && sales.steps[3].title.includes('Три'), 'у продажи 6 шагов, включая «Три да»');
  ok(/Асхат/.test(sales.first_message) && /\{имя\}/.test(sales.first_message), 'первое сообщение из скрипта владельца с переменной {имя}');
  ok(scenarios.render('Здравствуйте, {имя}! Это {компания}', { name: '', company: '' }) === 'Здравствуйте! Это вашей компании', 'без имени обращение не ломается');

  scenarios.saveDraft('sales', { goal: 'ЧЕРНОВАЯ ЦЕЛЬ' });
  ok(scenarios.get('sales').goal !== 'ЧЕРНОВАЯ ЦЕЛЬ', 'черновик не меняет рабочую версию');
  ok(scenarios.getDraft('sales').goal === 'ЧЕРНОВАЯ ЦЕЛЬ' && scenarios.list().find(s => s.key === 'sales').hasDraft, 'черновик виден в редакторе');
  const p1 = buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenarioKey: 'sales' });
  ok(!p1.includes('ЧЕРНОВАЯ ЦЕЛЬ'), 'бот в работе не видит черновик');
  const p2 = buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenario: scenarios.getDraft('sales') });
  ok(p2.includes('ЧЕРНОВАЯ ЦЕЛЬ'), 'тест-чат видит черновик');
  scenarios.approve('sales');
  ok(scenarios.get('sales').goal === 'ЧЕРНОВАЯ ЦЕЛЬ' && !scenarios.list().find(s => s.key === 'sales').hasDraft, '«Одобрить» переводит черновик в работу');
  ok(scenarios.history('sales').length === 1, 'прошлая версия ушла в историю');
  scenarios.restore('sales', scenarios.history('sales')[0].id); scenarios.approve('sales');
  ok(scenarios.get('sales').goal.startsWith('Записать'), 'версию из истории можно вернуть');

  const n = scenarios.create({ name: 'Гипотеза Б', copy_from: 'sales' });
  ok(n.status === 'draft', 'новый сценарий начинается черновиком');
  ok(scenarios.get(n.key).steps.length === 6, 'копия наследует шаги');

  // база знаний
  ok(kb.list().filter(d => d.mode === 'always').length === 4, 'знания из старых настроек перенесены в документы');
  kb.upsert(null, { title: 'Адреса ЖК', mode: 'search', content: 'Legenda: проспект Аль-Фараби 21, Медеуский район.\n\nSamal Tower: улица Жолдасбекова 97, 12 лифтов.\n\nКомфорт Сити: Бостандыкский район, 11 проекторов.' });
  const f = kb.forPrompt('sales', 'а где находится Legenda, какой адрес?');
  ok(f.found.includes('Аль-Фараби') && f.used.includes('Адреса ЖК'), 'поиск по базе находит нужный абзац');
  ok(!kb.forPrompt('sales', 'привет').found, 'на пустой вопрос лишнего не подтягивает');
  const p3 = buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenarioKey: 'sales', lastClientText: 'адрес Legenda?' });
  ok(p3.includes('Аль-Фараби') && p3.includes('клиент не обязан идти по сценарию'), 'найденное и правило «отойти от сценария» попадают в промпт');

  // docx: собираем минимальный Word-файл
  const xml = Buffer.from('<w:document><w:body><w:p><w:r><w:t>Скрипт: здравствуйте &amp; добрый день</w:t></w:r></w:p><w:p><w:r><w:t>Второй абзац</w:t></w:r></w:p></w:body></w:document>');
  const comp = zlib.deflateRawSync(xml), name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(xml.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(0, 42);
  const body = Buffer.concat([local, name, comp]); const cd = Buffer.concat([cen, name]);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(body.length, 16);
  const text = kb.extractText('script.docx', Buffer.concat([body, cd, end]).toString('base64'));
  ok(text.includes('здравствуйте & добрый день') && text.includes('Второй абзац'), 'текст из Word (.docx) извлекается');
  assert.throws(() => kb.extractText('old.doc', 'AAAA')); passed++; console.log('✓ старый .doc отклоняется с понятной ошибкой');

  // живой поток
  let events = 0; bus.on('change', () => events++);
  db.prepare(`INSERT INTO managers(name, work_days, work_from, work_to) VALUES('Тест','1,2,3,4,5,6,7','00:00','23:59')`).run();
  const c = await engine.recordInbound({ from: '77015550000', id: 'v2-1', text: 'Здравствуйте, сколько стоит?' });
  await sleep(20);
  ok(events > 0, 'входящее сообщение поднимает событие для живой панели');
  ok(c.scenario === 'sales', 'входящий начинает с основного сценария');

  // подсказка руководителя
  await engine.setHint(c.id, 'Предложи встречу сразу', false);
  ok(db.prepare('SELECT bot_hint FROM contacts WHERE id = ?').get(c.id).bot_hint === 'Предложи встречу сразу', 'подсказка сохраняется');
  const p4 = buildSystemPrompt({ contact: engine.getContact(c.id), slots: [], scenarioKey: 'sales' });
  ok(p4.includes('УКАЗАНИЕ РУКОВОДИТЕЛЯ') && p4.includes('Предложи встречу сразу'), 'подсказка попадает боту');
  await engine.replyTo(c.id);
  const after = engine.getContact(c.id);
  ok(!after.bot_hint, 'подсказка одноразовая: после ответа стирается');
  ok(db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND direction = 'note'`).get(c.id).n === 1, 'подсказка видна в переписке заметкой');

  // тест-чат без WhatsApp
  const out = await brain.think({ contact: { id: null, phone: '7', fields: '{}', stage: 'replied', step: 1 }, slots: [], scenario: scenarios.getDraft('sales'), turns: [{ role: 'assistant', content: 'Здравствуйте!' }, { role: 'user', content: 'сколько стоит?' }] });
  ok(Array.isArray(out.messages) && out.messages.length, 'тест-чат: бот отвечает на переписку из панели');
  ok(typeof await brain.playClient({ persona: 'скептик', turns: [{ role: 'assistant', content: 'Здравствуйте' }] }) === 'string', 'ИИ-клиент отвечает в тест-чате');
  ok(db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id IS NULL`).get().n === 0, 'тест-чат ничего не пишет в базу переписок');

  // шаг сценария из ответа модели
  await engine.recordInbound({ from: '77015550000', id: 'v2-2', text: 'Да, интересно' });
  const origThink = brain.think;
  brain.think = async () => ({ messages: ['Отлично'], stage: 'qualified', action: { type: 'none' }, step: 4, off_script: true, kb_used: ['Цены'], fields: {} });
  await engine.replyTo(c.id);
  brain.think = origThink;
  const c2 = engine.getContact(c.id);
  ok(c2.step === 4 && JSON.parse(c2.kb_used)[0] === 'Цены', 'шаг сценария и использованные документы сохраняются в карточке');


  // ---------- 2.2: цель + инструкции + шаблоны; бот сам выбирает сценарий ----------
  const s0 = scenarios.get('sales');
  ok(s0.tpl_on && /Асхат/.test(s0.templates[0].text), 'первое сообщение стало шаблоном №1');
  ok(s0.instructions.includes('Три «да»') && s0.instructions.includes('Что узнать у клиента'), 'мастер-промпт склеен в «Инструкции»');
  scenarios.saveDraft('partners', { goal: 'ЦЕЛЬ-П', instructions: 'ИНСТР-П', tpl_on: true, templates: [{ text: 'ПЕРВОЕ-П {имя}' }, { text: 'ШАБЛОН-2', attach: { kind: 'link', url: 'https://elevision.kz/x' } }] });
  scenarios.approve('partners');
  const pp = buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenarioKey: 'partners' });
  ok(['ЦЕЛЬ-П', 'ИНСТР-П', 'ПЕРВОЕ-П', 'ШАБЛОН-2', 'https://elevision.kz/x'].every(x => pp.includes(x)), 'цель, инструкции, шаблоны и ссылка попадают боту');
  ok(scenarios.get('partners').first_message === 'ПЕРВОЕ-П {имя}', 'шаблон №1 — первое сообщение рассылки');
  ok(pp.includes('Не ответил на твой вопрос') && pp.includes('Перебил'), 'правила гибкости в промпте');
  scenarios.saveDraft('partners', { tpl_on: false }); scenarios.approve('partners');
  const pOff = buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenarioKey: 'partners' });
  ok(!pOff.includes('ШАБЛОН-2') && scenarios.get('partners').first_message === '' && engine.scenarioChain('partners')[0].ai, 'шаблоны выключены: бот их не видит, первое сообщение пишет ИИ');
  assert.throws(() => { scenarios.saveDraft('zhk', { goal: '  ' }); scenarios.approve('zhk'); }, /цель/); passed++; console.log('✓ без цели сценарий не одобряется');
  assert.throws(() => { scenarios.saveDraft('zhk', { goal: 'x', tpl_on: true, templates: [{ text: ' ' }] }); scenarios.approve('zhk'); }, /пустые/); passed++; console.log('✓ включённые пустые шаблоны не одобряются');
  scenarios.discardDraft('zhk');
  ok(scenarios.saveDraft('zhk', { templates: Array.from({ length: 14 }, (_, i) => ({ text: 't' + i })) }).templates.length === 10, 'не больше 10 шаблонов');
  ok(scenarios.saveDraft('zhk', { templates: [{ text: 'a', attach: { kind: 'video', file: '../../etc/passwd' } }] }).templates[0].attach === undefined, 'вложение с чужим путём отбрасывается');
  scenarios.discardDraft('zhk');

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64').toString('base64');
  const { mediaFor, mediaAllowed } = require('../src/media');
  const att = scenarios.addFile('partners', { file_name: 'Голос.mp3', data: png, note: '__tpl' });
  ok(att.kind === 'audio', 'аудио распознаётся как аудио');
  ok(!mediaAllowed(att.file, 'partners'), 'вложение без шаблона боту недоступно');
  scenarios.saveDraft('partners', { tpl_on: true, templates: [{ text: 'Привет' }, { text: 'Послушайте', attach: { kind: 'audio', file: att.file, name: 'Голос.mp3', id: att.id } }] }); scenarios.approve('partners');
  ok(mediaFor('partners').some(f => f.file === att.file && f.note === 'вложение к шаблону 2'), 'вложение шаблона доступно боту и подписано');
  const common = scenarios.addFile('_common', { file_name: 'promo.mp4', data: png, note: 'общее видео' });
  ok(mediaAllowed(common.file, 'sales') && !mediaAllowed(att.file, 'sales'), 'общие файлы уходят всем, вложения шаблонов — только своему сценарию');
  const docF = scenarios.addFile('partners', { file_name: 'Условия партнёрства.docx', data: Buffer.concat([body, cd, end]).toString('base64') });
  ok(docF.kind === 'document' && docF.doc_id && kb.get(docF.doc_id).scenario === 'partners', 'документ сразу читается в базу знаний');
  scenarios.removeFile(docF.id);
  ok(!kb.get(docF.doc_id), 'удаление файла убирает и его текст из базы');

  // бот сам выбирает сценарий
  const pr = buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenarioKey: 'sales', route: true });
  ok(pr.includes('Другие сценарии') && pr.includes('zhk:'), 'в живом диалоге бот видит другие сценарии');
  ok(!buildSystemPrompt({ contact: { phone: '7', fields: '{}', stage: 'replied' }, slots: [], scenario: scenarios.get('sales') }).includes('Другие сценарии'), 'тест-чат держится выбранного сценария');
  const r1 = await engine.recordInbound({ from: '77017770000', id: 'r-1', text: 'Я управляющий ЖК, хотим поставить у себя' });
  let calls = 0; const th = brain.think;
  brain.think = async a => { calls++; return calls === 1 ? { messages: ['x'], stage: 'replied', action: { type: 'none' }, scenario: 'zhk', fields: {} } : { messages: ['По ЖК'], stage: 'replied', action: { type: 'none' }, fields: {}, _sc: a.scenarioKey }; };
  await engine.replyTo(r1.id);
  brain.think = th;
  ok(engine.getContact(r1.id).scenario === 'zhk' && calls === 2, 'бот переключил сценарий и ответил уже по нему');

  // первое сообщение без шаблонов пишет ИИ
  scenarios.saveDraft('revive', { tpl_on: false }); scenarios.approve('revive');
  const nc = db.prepare(`INSERT INTO contacts(phone, name, stage) VALUES('77018880000', 'Айдар', 'new')`).run().lastInsertRowid;
  const sent = await engine.startManual(nc, null, 'revive', true);
  await sleep(50);
  ok(sent && db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND direction = 'out'`).get(nc).n >= 1, 'рассылка без шаблонов: первое сообщение написал ИИ');
  // шаблон с вложением: текст + файл
  const sent2 = await engine.startManual(db.prepare(`INSERT INTO contacts(phone, name, stage) VALUES('77018880001', 'Ерлан', 'new')`).run().lastInsertRowid, null, 'partners', true);
  const lastC = db.prepare(`SELECT id FROM contacts WHERE phone = '77018880001'`).get().id;
  ok(sent2 && db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND direction = 'out'`).get(lastC).n === 1, 'первое сообщение из шаблона №1');

  // дожим молчащего клиента в диалоге: пишет ИИ
  const q = await engine.recordInbound({ from: '77016660000', id: 'q-1', text: 'Здравствуйте' });
  await engine.replyTo(q.id); await sleep(1500); await engine.flushOutbox();
  db.prepare(`UPDATE contacts SET scenario = 'partners', stage = 'replied', last_inbound_at = ?, last_outbound_at = ? WHERE id = ?`).run(new Date(Date.now() - 30 * 3600e3).toISOString(), new Date(Date.now() - 29 * 3600e3).toISOString(), q.id);
  const beforeOut = db.prepare(`SELECT COUNT(*) n FROM outbox WHERE contact_id = ?`).get(q.id).n;
  await engine.campaignTick();
  ok(db.prepare(`SELECT COUNT(*) n FROM outbox WHERE contact_id = ?`).get(q.id).n > beforeOut && engine.getContact(q.id).nudges === 1, 'молчит дольше суток: бот сам пишет напоминание');

  console.log(`\nПроверки версии 2 пройдены: ${passed}`);
  process.exit(0);
})().catch(e => { console.error('✗', e.message); process.exit(1); });
