// Сквозная проверка боевого пути: настоящие HTTP-запросы к локальным двойникам WhatsApp Cloud API и Claude API.
// node test/integration.js
const http = require('http'), crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };

const waCalls = [], claudeCalls = []; let claudeFail = 0, script = () => ({ messages: ['Добрый день'], stage: 'replied', action: { type: 'none' } });
const waErrors = {}; // phone -> code
const read = req => new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(JSON.parse(b || '{}'))); });
const mock = http.createServer(async (req, res) => {
  const body = await read(req); res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/messages') {
    claudeCalls.push({ headers: req.headers, body });
    if (claudeFail > 0) { claudeFail--; res.statusCode = 529; return res.end(JSON.stringify({ error: { message: 'overloaded' } })); }
    return res.end(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input: script(body) }] }));
  }
  waCalls.push({ url: req.url, auth: req.headers.authorization, body });
  const code = waErrors[body.to];
  if (code) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: `(#${code}) test`, code, error_data: { details: 'test' } } })); }
  res.end(JSON.stringify({ messages: [{ id: 'wamid.' + crypto.randomUUID() }] }));
});

(async () => {
  await new Promise(r => mock.listen(0, r)); const mp = mock.address().port;
  Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'evint-')), WA_TOKEN: 'T', WA_PHONE_NUMBER_ID: 'PN1', WA_APP_SECRET: 'sec', WA_API_BASE: `http://127.0.0.1:${mp}`,
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_API_URL: `http://127.0.0.1:${mp}`, ADMIN_PASSWORD: '', TELEGRAM_BOT_TOKEN: '', CRM_WEBHOOK_URL: '' });
  const { db, setSetting, getSetting } = require('../src/db');
  const { app, tick } = require('../src/server');
  const engine = require('../src/engine');
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  setSetting('schedule', { ...getSetting('schedule'), send_days: [1,2,3,4,5,6,7], send_from: '00:00', send_to: '23:59', reply_from: '00:00', reply_to: '23:59', reply_delay_min: 0, reply_delay_max: 0, typing_ms_per_char: 1, gap_between_sends_sec: 0 });
  db.prepare(`INSERT INTO managers(name, work_days, work_from, work_to) VALUES('М','1,2,3,4,5,6,7','00:00','23:59')`).run();
  const hook = (payload, sig) => { const raw = JSON.stringify(payload); return fetch(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig ?? 'sha256=' + crypto.createHmac('sha256', 'sec').update(raw).digest('hex') }, body: raw }); };
  const inbound = (from, text, id = 'wamid.in' + Math.random()) => hook({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Клиент' } }], messages: [{ from, id, type: 'text', text: { body: text } }] } }] }] });
  const settle = async (n = 4) => { for (let i = 0; i < n; i++) { await tick(); await sleep(1300); } };
  const C = phone => db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);

  // 1. подпись вебхука
  ok((await inbound('77010000001', 'x', undefined) , (await hook({ entry: [] }, 'sha256=bad')).status === 401), 'вебхук с неверной подписью отклоняется (401)');
  db.prepare('DELETE FROM contacts').run(); waCalls.length = 0; claudeCalls.length = 0;

  // 2. входящее → Claude → пузыри в WhatsApp
  script = () => ({ messages: ['Добрый день — рад знакомству', '**Подскажите**, вы «маркетолог»?'], stage: 'replied', fields: { company: 'Lexus' }, action: { type: 'none' }, summary: 'тест' });
  ok((await inbound('77010000001', 'Здравствуйте, интересует реклама', 'wamid.A')).status === 200, 'подписанный вебхук принят');
  await settle();
  const cc = claudeCalls[0];
  ok(cc && cc.headers['x-api-key'] === 'k' && cc.headers['anthropic-version'] === '2023-06-01', 'Claude: ключ и версия API в заголовках');
  ok(cc.body.tool_choice.name === 'respond' && cc.body.tools[0].input_schema && !('temperature' in cc.body), 'Claude: принудительный инструмент respond, без температуры по умолчанию');
  ok(cc.body.messages.at(-1).role === 'user' && cc.body.messages[0].role === 'user' && /Свободные слоты/.test(cc.body.system), 'Claude: история начинается и кончается репликой клиента, слоты в промпте');
  const typing = waCalls.find(c => c.body.status === 'read');
  ok(typing && typing.body.message_id === 'wamid.A' && typing.body.typing_indicator.type === 'text', 'WhatsApp: «прочитано» и индикатор набора по контракту');
  const texts = waCalls.filter(c => c.body.type === 'text');
  ok(texts.length === 2 && texts[0].url === '/v23.0/PN1/messages' && texts[0].auth === 'Bearer T' && texts[0].body.messaging_product === 'whatsapp' && texts[0].body.to === '77010000001', 'WhatsApp: текст уходит на верный адрес с токеном');
  ok(texts.every(t => !/[—«»*]/.test(t.body.text.body)), 'длинное тире, ёлочки и жирный вычищены перед отправкой');
  ok(C('77010000001').company === 'Lexus' && C('77010000001').summary === 'тест', 'карточка заполнена из ответа модели');

  // 3. сбой Claude: повтор внутри вызова
  claudeFail = 2; waCalls.length = 0; await inbound('77010000001', 'ещё вопрос'); await settle(5);
  ok(waCalls.some(c => c.body.type === 'text'), 'Claude дважды ответил 529 — бот повторил запрос и ответил клиенту');

  // 4. встреча и перенос
  const { freeSlots } = require('../src/slots'); const s = freeSlots(6);
  script = () => ({ messages: ['Записал'], stage: 'meeting_set', abc: 'A', action: { type: 'book_meeting', slot: s[0].iso, format: 'online' } });
  await inbound('77010000001', 'давайте'); await settle();
  let ms = db.prepare('SELECT * FROM meetings ORDER BY id').all();
  ok(ms.length === 1 && ms[0].status === 'planned' && C('77010000001').stage === 'meeting_set', 'встреча назначена по решению модели');
  script = body => (ok(/УЖЕ назначена встреча/.test(body.system), 'модель знает о назначенной встрече'), { messages: ['Перенёс'], stage: 'meeting_set', action: { type: 'book_meeting', slot: s[2].iso } });
  await inbound('77010000001', 'перенесите'); await settle();
  ms = db.prepare('SELECT * FROM meetings ORDER BY id').all();
  ok(ms.length === 2 && ms[0].status === 'cancelled' && ms[1].status === 'planned', 'перенос: старая встреча отменена, новая назначена');
  script = () => ({ messages: ['Ок'], stage: 'meeting_set', action: { type: 'book_meeting', slot: '2020-01-01T10:00:00.000Z' } });
  waCalls.length = 0; await inbound('77010000001', 'а в прошлом году?'); await settle();
  ok(db.prepare(`SELECT COUNT(*) n FROM meetings WHERE status='planned'`).get().n <= 1 && waCalls.some(c => /заняли|Уточню/.test(c.body.text?.body || '')), 'время не из свободных слотов не подтверждается');

  // 5. человек забирает диалог: недосказанное ботом не уходит
  script = () => ({ messages: ['раз', 'два два два два два два два два два два два два два два два два два два два два'], stage: 'replied', action: { type: 'none' } });
  setSetting('schedule', { ...getSetting('schedule'), typing_ms_per_char: 100 });
  waCalls.length = 0; await inbound('77010000001', 'вопрос'); await tick(); await sleep(500); await tick();
  await fetch(base + '/api/contacts/' + C('77010000001').id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bot_paused: true }) });
  await sleep(9500); await tick();
  ok(waCalls.filter(c => c.body.type === 'text').length === 1, 'после «Взять диалог» второй пузырь бота не отправлен');
  setSetting('schedule', { ...getSetting('schedule'), typing_ms_per_char: 1 });

  // 6. кампания: шаблон по контракту, ошибки, пауза
  const imp = require('../src/importer').importList({ name: 'L', text: 'Телефон;Имя;Компания\n87020000001;Айдар Сеитов;Lexus\n87020000002;;\n87020000003;Нет Ватсапа;X\n87020000004;Пётр;Y' });
  db.prepare(`INSERT INTO campaigns(name, list_id, scenario, chain, daily_limit, status) VALUES('К',?, 'sales', ?, 100, 'running')`).run(imp.list_id, JSON.stringify([{ day: 0, template: 'cold_1' }, { day: 2, template: 'cold_2' }]));
  waErrors['77020000003'] = 131026; waCalls.length = 0;
  for (let i = 0; i < 6; i++) { await engine.campaignTick(); }
  const tp = waCalls.filter(c => c.body.type === 'template');
  const t1 = tp.find(c => c.body.to === '77020000001').body.template;
  ok(t1.name === 'elevision_cold_1' && t1.language.code === 'ru' && t1.components[0].type === 'body' && t1.components[0].parameters[0].text === 'Айдар' && t1.components[0].parameters[1].text === 'Lexus', 'WhatsApp: шаблон с именем, языком и параметрами по контракту');
  const t2 = tp.find(c => c.body.to === '77020000002').body.template.components[0].parameters;
  ok(t2.every(p => p.text && p.text.trim()), 'пустые имя и компания заменены, пустых параметров нет');
  ok(C('77020000003').stage === 'lost', 'номер без WhatsApp (131026) уходит в «Отказ», рассылка идёт дальше');
  ok(C('77020000004').stage === 'contacted', 'следующий контакт после ошибки получил сообщение');
  const before = waCalls.length; for (let i = 0; i < 5; i++) await engine.campaignTick();
  ok(waCalls.length === before, 'после обхода базы лишних отправок нет (нет зацикливания)');

  // 7. дожим при паузе кампании не уходит; после запуска уходит
  db.prepare(`UPDATE contacts SET next_touch_at = '2020-01-01T00:00:00.000Z' WHERE phone = '77020000001'`).run();
  db.prepare(`UPDATE campaigns SET status = 'paused'`).run(); await engine.campaignTick();
  ok(waCalls.length === before, 'кампания на паузе — дожим не отправлен');
  db.prepare(`UPDATE campaigns SET status = 'running'`).run(); await engine.campaignTick();
  ok(waCalls.at(-1).body.template?.name === 'elevision_cold_2' && C('77020000001').touch_step === 2, 'кампания запущена — ушёл второй шаг цепочки');

  // 8. шаблон не одобрен (132001): всё встаёт на паузу и не зацикливается
  db.prepare(`UPDATE contacts SET next_touch_at = '2020-01-01T00:00:00.000Z' WHERE phone = '77020000004'`).run();
  waErrors['77020000004'] = 132001; const b2 = waCalls.length;
  for (let i = 0; i < 5; i++) await engine.campaignTick();
  ok(db.prepare(`SELECT status FROM campaigns`).get().status === 'paused' && waCalls.length === b2 + 1, 'шаблон не одобрен: кампании на паузе после первой же ошибки');

  // 9. ошибка доставки приходит позже, в статусе
  const last = db.prepare(`SELECT wa_id FROM messages WHERE contact_id = ? AND template = 'elevision_cold_2'`).get(C('77020000001').id);
  await hook({ entry: [{ changes: [{ value: { statuses: [{ id: last.wa_id, status: 'failed', errors: [{ code: 131049, title: 'limit' }] }] } }] }] }); await sleep(300);
  const c1 = C('77020000001');
  ok(c1.touch_step === 1 && new Date(c1.next_touch_at) > Date.now() + 864e5, 'лимит рекламы на человека (131049) из статуса: шаг будет повторён через 2 дня');
  await hook({ entry: [{ changes: [{ value: { statuses: [{ id: last.wa_id, status: 'delivered' }] } }] }] }); await sleep(200);
  ok(db.prepare('SELECT status FROM messages WHERE wa_id = ?').get(last.wa_id).status === 'failed', 'запоздавший статус не затирает ошибку');

  // 10. окно 24 часа
  db.prepare(`UPDATE contacts SET last_inbound_at = '2020-01-01T00:00:00.000Z' WHERE phone = '77010000001'`).run(); const b3 = waCalls.length;
  const r = await (await fetch(base + `/api/contacts/${C('77010000001').id}/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'привет' }) })).json();
  ok(r.ok === false && waCalls.length === b3, 'вне окна 24 часов свободный текст не отправляется');

  // 11. «стоп» кнопкой шаблона и песочница закрыта в боевом режиме
  await hook({ entry: [{ changes: [{ value: { messages: [{ from: '77020000002', id: 'wamid.btn', type: 'button', button: { text: 'Отписаться' } }] } }] }] }); await sleep(300);
  ok(C('77020000002').opted_out === 1, 'кнопка «Отписаться» в шаблоне отписывает клиента');
  ok((await fetch(base + '/api/sandbox/inbound', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"x"}' })).status === 400, 'в боевом режиме поддельные входящие из панели запрещены');

  console.log(`\nСквозные проверки пройдены: ${passed}`); process.exit(0);
})().catch(e => { console.error('✗', e.message, '\n', e.stack.split('\n').slice(1, 4).join('\n')); process.exit(1); });
