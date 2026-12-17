// Сквозная проверка пути через 360dialog: node test/integration360.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), { spawn } = require('child_process');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };
const calls = [];
const mock = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  const body = JSON.parse(b || '{}'); calls.push({ method: req.method, url: req.url, key: req.headers['d360-api-key'], body }); res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/messages') return res.end(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input: { messages: ['Добрый день'], stage: 'replied', action: { type: 'none' } } }] }));
  if (req.url === '/v1/configs/webhook') return res.end(JSON.stringify({ url: body.url || 'https://bot.example.kz/webhook' }));
  res.end(JSON.stringify({ messages: [{ id: 'wamid.' + Math.random() }] }));
}); });
(async () => {
  await new Promise(r => mock.listen(0, r)); const mp = mock.address().port;
  const env = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ev360-')), D360_API_KEY: 'KEY360', D360_API_BASE: `http://127.0.0.1:${mp}`, WEBHOOK_SECRET: 'whsec', PUBLIC_URL: 'https://bot.example.kz',
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_API_URL: `http://127.0.0.1:${mp}`, ADMIN_PASSWORD: '', WA_TOKEN: '', WA_PHONE_NUMBER_ID: '', WA_PROVIDER: '' };
  Object.assign(process.env, env);
  const config = require('../src/config');
  ok(config.is360() && !config.sandbox(), 'один ключ D360_API_KEY включает боевой режим через 360dialog');
  const { db, setSetting, getSetting } = require('../src/db');
  const { app, tick } = require('../src/server'); const engine = require('../src/engine');
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  setSetting('schedule', { ...getSetting('schedule'), reply_from: '00:00', reply_to: '23:59', reply_delay_min: 0, reply_delay_max: 0, typing_ms_per_char: 1 });
  const hook = (payload, auth) => fetch(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(payload) });
  const msg = { entry: [{ changes: [{ value: { contacts: [{ wa_id: '77013330001', profile: { name: 'Клиент' } }], messages: [{ from: '77013330001', id: 'wamid.Q', type: 'text', text: { body: 'Здравствуйте' } }] } }] }] };
  ok((await hook(msg)).status === 401 && (await hook(msg, 'Bearer wrong')).status === 401, 'вебхук без секретного заголовка отклоняется');
  ok((await hook(msg, 'Bearer whsec')).status === 200, 'вебхук с секретом принят');
  for (let i = 0; i < 4; i++) { await tick(); await sleep(1200); }
  const sent = calls.find(c => c.url === '/messages' && c.body.type === 'text');
  ok(sent && sent.key === 'KEY360' && sent.body.messaging_product === 'whatsapp' && sent.body.to === '77013330001', '360dialog: ответ ушёл на /messages с заголовком D360-API-KEY');
  ok(calls.some(c => c.url === '/messages' && c.body.status === 'read' && c.body.typing_indicator), '360dialog: «прочитано» и индикатор набора');
  // менеджер ответил с телефона → бот замолкает
  await hook({ entry: [{ changes: [{ field: 'smb_message_echoes', value: { message_echoes: [{ from: '77000000000', to: '77013330001', id: 'wamid.E', type: 'text', text: { body: 'Это Арсен, наберу вас' } }] } }] }] }, 'Bearer whsec'); await sleep(8600);
  const c = db.prepare(`SELECT * FROM contacts WHERE phone = '77013330001'`).get();
  ok(c.bot_paused === 1 && db.prepare(`SELECT author FROM messages WHERE wa_id = 'wamid.E'`).get().author === 'human', 'менеджер написал с телефона: сообщение в ленте, бот в этом диалоге на паузе');
  const n = calls.length; await hook({ entry: [{ changes: [{ value: { messages: [{ from: '77013330001', id: 'wamid.Q2', type: 'text', text: { body: 'ок' } }] } }] }] }, 'Bearer whsec');
  for (let i = 0; i < 3; i++) { await tick(); await sleep(700); }
  ok(!calls.slice(n).some(c => c.url === '/messages' && c.body.type === 'text'), 'пока диалог ведёт менеджер, бот не отвечает');
  const r = await new Promise(res => spawn('node', [path.join(__dirname, '..', 'scripts', 'setup-360dialog.js')], { env: { ...process.env, ...env } }).on('exit', status => res({ status })));
  const set = calls.find(c => c.method === 'POST' && c.url === '/v1/configs/webhook');
  ok(r.status === 0 && set && set.body.url === 'https://bot.example.kz/webhook' && set.body.headers.Authorization === 'Bearer whsec' && set.key === 'KEY360', 'npm run connect ставит вебхук с секретным заголовком');
  console.log(`\nПроверки 360dialog пройдены: ${passed}`); process.exit(0);
})().catch(e => { console.error('✗', e.message); process.exit(1); });
