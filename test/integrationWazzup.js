// Сквозная проверка пути через Wazzup: node test/integrationWazzup.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), { spawn } = require('child_process');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };
const calls = []; const errFor = {}; let channels = [{ channelId: 'ch-qr', transport: 'whatsapp', plainId: '77000000001', state: 'active' }, { channelId: 'ch-waba', transport: 'wapi', plainId: '77000000002', state: 'active' }];
let script = () => ({ messages: ['Добрый день'], stage: 'replied', action: { type: 'none' } });
const mock = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  const body = b ? JSON.parse(b) : {}; calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body }); res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/messages') return res.end(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input: script() }] }));
  if (req.url === '/v3/channels') return res.end(JSON.stringify(channels));
  if (req.url === '/v3/templates/whatsapp') return res.end(JSON.stringify([{ templateGuid: 'guid-cold1', name: 'elevision_cold_1', status: 'APPROVED' }, { templateGuid: 'guid-cold2', name: 'elevision_cold_2', status: 'PENDING' }]));
  if (req.url === '/v3/webhooks') return res.end(JSON.stringify(req.method === 'PATCH' ? { ok: true } : { webhooksUri: 'https://bot.example.kz/webhook/wazzup/whsec' }));
  if (req.url === '/v3/message') {
    const e = errFor[body.chatId]; if (e) { res.statusCode = 400; return res.end(JSON.stringify({ status: 400, error: e, description: 'test' })); }
    res.statusCode = 201; return res.end(JSON.stringify({ messageId: 'wz-' + Math.random(), chatId: body.chatId }));
  }
  res.statusCode = 404; res.end('{}');
}); });
(async () => {
  await new Promise(r => mock.listen(0, r)); const mp = mock.address().port;
  const env = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'evwz-')), WAZZUP_API_KEY: 'WZKEY', WAZZUP_API_BASE: `http://127.0.0.1:${mp}`, WEBHOOK_SECRET: 'whsec', PUBLIC_URL: 'https://bot.example.kz',
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_API_URL: `http://127.0.0.1:${mp}`, ADMIN_PASSWORD: '', WA_TOKEN: '', WA_PHONE_NUMBER_ID: '', WA_PROVIDER: '', D360_API_KEY: '', WAZZUP_CHANNEL_ID: '' };
  Object.assign(process.env, env);
  const config = require('../src/config');
  ok(config.isWazzup() && !config.sandbox(), 'один ключ WAZZUP_API_KEY включает боевой режим через Wazzup');
  const { db, setSetting, getSetting } = require('../src/db');
  const { app, tick } = require('../src/server'); const engine = require('../src/engine');
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  setSetting('schedule', { ...getSetting('schedule'), send_days: [1,2,3,4,5,6,7], send_from: '00:00', send_to: '23:59', reply_from: '00:00', reply_to: '23:59', reply_delay_min: 0, reply_delay_max: 0, typing_ms_per_char: 1, gap_between_sends_sec: 0 });
  const hook = (payload, secret = 'whsec') => fetch(`${base}/webhook/wazzup/${secret}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const C = phone => db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);

  ok((await hook({ test: true })).status === 200, 'проверочный запрос Wazzup {test:true} получает 200');
  ok((await hook({ test: true }, 'wrong')).status === 401, 'вебхук с неверным секретом в адресе отклоняется');

  // входящее → ответ
  await hook({ messages: [
    { messageId: 'in-1', channelId: 'ch-waba', chatType: 'whatsapp', chatId: '77014440001', type: 'text', status: 'inbound', isEcho: false, text: 'Здравствуйте', contact: { name: '77014440001' } },
    { messageId: 'in-g', channelId: 'ch-waba', chatType: 'whatsgroup', chatId: 'group1', type: 'text', status: 'inbound', isEcho: false, text: 'в группе' },
    { messageId: 'in-x', channelId: 'ch-qr', chatType: 'whatsapp', chatId: '77019999999', type: 'text', status: 'inbound', isEcho: false, text: 'на другой канал' } ] });
  for (let i = 0; i < 4; i++) { await tick(); await sleep(1200); }
  const sent = calls.find(c => c.url === '/v3/message');
  ok(sent && sent.auth === 'Bearer WZKEY' && sent.body.channelId === 'ch-waba' && sent.body.chatType === 'whatsapp' && sent.body.chatId === '77014440001' && sent.body.text === 'Добрый день', 'Wazzup: ответ ушёл через канал WABA по контракту');
  ok(C('77014440001').name === null, 'номер вместо имени от Wazzup не записывается как имя');
  ok(!C('77019999999') && db.prepare('SELECT COUNT(*) n FROM contacts').get().n === 1, 'группы и сообщения чужого канала игнорируются');
  const our = db.prepare(`SELECT wa_id FROM messages WHERE direction = 'out' LIMIT 1`).get().wa_id;

  // статусы и эхо
  await hook({ statuses: [{ messageId: our, status: 'delivered' }, { messageId: our, status: 'edited' }] }); await sleep(200);
  ok(db.prepare('SELECT status FROM messages WHERE wa_id = ?').get(our).status === 'delivered', 'статус доставки обновляется');
  await hook({ messages: [{ messageId: our, channelId: 'ch-waba', chatType: 'whatsapp', chatId: '77014440001', type: 'text', status: 'sent', isEcho: true, text: 'Добрый день' },
    { messageId: 'human-1', channelId: 'ch-waba', chatType: 'whatsapp', chatId: '77014440001', type: 'text', status: 'sent', isEcho: true, text: 'Это Арсен, подключаюсь', authorName: 'Арсен' }] });
  ok(C('77014440001').bot_paused === 0, 'эхо обрабатывается с задержкой (защита от гонки с собственным сообщением)');
  await sleep(8600);
  ok(C('77014440001').bot_paused === 1 && db.prepare(`SELECT COUNT(*) n FROM messages WHERE wa_id = ?`).get(our).n === 1, 'эхо своего сообщения не дублируется; ответ менеджера из Wazzup ставит бота на паузу');

  // кампания: шаблон, ошибки
  const imp = require('../src/importer').importList({ name: 'L', text: 'Телефон;Имя;Компания\n87024440001;Айдар;Lexus\n87024440002;Нет;X\n87024440003;Спам;Y' });
  db.prepare(`INSERT INTO campaigns(name, list_id, scenario, chain, daily_limit, status) VALUES('К',?, 'sales', ?, 100, 'running')`).run(imp.list_id, JSON.stringify([{ day: 0, template: 'cold_1' }, { day: 2, template: 'cold_2' }]));
  errFor['77024440002'] = 'BAD_CONTACT';
  await engine.campaignTick(); await engine.campaignTick();
  const t = calls.find(c => c.url === '/v3/message' && c.body.chatId === '77024440001');
  ok(t && t.body.templateId === 'guid-cold1' && JSON.stringify(t.body.templateValues) === '["Айдар","Lexus"]' && !('text' in t.body), 'Wazzup: шаблон уходит по templateGuid с переменными');
  ok(C('77024440002').stage === 'lost', 'BAD_CONTACT → «Отказ», рассылка идёт дальше');
  errFor['77024440003'] = 'MESSAGES_IS_SPAM'; await engine.campaignTick();
  ok(db.prepare('SELECT status FROM campaigns').get().status === 'paused', 'Wazzup пометил сообщение как спам → все кампании на паузе');
  db.prepare(`UPDATE campaigns SET status = 'running'`).run(); delete errFor['77024440003'];
  db.prepare(`UPDATE contacts SET next_touch_at = '2020-01-01T00:00:00.000Z' WHERE phone = '77024440001'`).run();
  const n = calls.filter(c => c.url === '/v3/message').length; await engine.campaignTick();
  ok(calls.filter(c => c.url === '/v3/message').length === n && db.prepare('SELECT status FROM campaigns').get().status === 'paused', 'шаблон на модерации (PENDING) не отправляется, кампании встают на паузу');

  // ошибка доставки в статусе
  const m1 = db.prepare(`SELECT wa_id FROM messages WHERE contact_id = ? AND template IS NOT NULL`).get(C('77024440001').id).wa_id;
  await hook({ statuses: [{ messageId: m1, status: 'error', error: { error: 'BAD_CONTACT', description: 'нет whatsapp' } }] }); await sleep(200);
  ok(C('77024440001').stage === 'lost', 'ошибка доставки из статуса Wazzup обрабатывается');

  // канал QR: писать первым нельзя
  const wz = require('../src/wazzup'); let code;
  channels = [channels[0]]; process.env.WAZZUP_CHANNEL_ID = ''; 
  const r = await new Promise(res => { let out = ''; const p = spawn('node', [path.join(__dirname, '..', 'scripts', 'connect.js')], { env: { ...process.env, ...env } }); p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('exit', status => res({ status, out })); });
  ok(r.status !== 0 && /нет канала WhatsApp Business API/.test(r.out), 'без канала WABA подключение останавливается с понятной ошибкой');
  channels = [{ channelId: 'ch-waba', transport: 'wapi', plainId: '77000000002', state: 'active' }];
  const r2 = await new Promise(res => { let out = ''; const p = spawn('node', [path.join(__dirname, '..', 'scripts', 'connect.js')], { env: { ...process.env, ...env } }); p.stdout.on('data', d => out += d); p.on('exit', status => res({ status, out })); });
  const set = calls.find(c => c.method === 'PATCH' && c.url === '/v3/webhooks');
  ok(r2.status === 0 && set && set.body.webhooksUri === 'https://bot.example.kz/webhook/wazzup/whsec' && set.body.subscriptions.messagesAndStatuses === true, 'npm run connect подписывает вебхук Wazzup');
  console.log(`\nПроверки Wazzup пройдены: ${passed}`); process.exit(0);
})().catch(e => { console.error('✗', e.message, e.stack.split('\n')[1]); process.exit(1); });
