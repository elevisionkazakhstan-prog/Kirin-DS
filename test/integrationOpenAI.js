// Проверка мозга через OpenAI API на HTTP-двойнике: node test/integrationOpenAI.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };
const calls = []; let mode = 'ok';
const answer = { messages: ['Скажу, только уточню пару моментов', 'Где у вас точки продаж?'], stage: 'qualified', abc: 'B', fields: { need: 'реклама' }, action: { type: 'none' }, summary: 'спросил цену' };
const mock = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  const body = JSON.parse(b); calls.push({ url: req.url, auth: req.headers.authorization, body }); res.setHeader('content-type', 'application/json');
  if (mode === 'no_effort' && 'reasoning' in body) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: "Function tools with reasoning_effort are not supported for this model." } })); }
  if (mode === '429') { mode = 'ok'; res.statusCode = 429; return res.end(JSON.stringify({ error: { message: 'rate limit' } })); }
  if (mode === '401') { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } })); }
  res.end(JSON.stringify({ status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'function_call', call_id: 'c1', name: 'respond', arguments: JSON.stringify(answer) }] }));
}); });
(async () => {
  await new Promise(r => mock.listen(0, r)); const mp = mock.address().port;
  Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'evoa-')), OPENAI_API_KEY: 'sk-test', OPENAI_API_URL: `http://127.0.0.1:${mp}`, OPENAI_MODEL: '', ANTHROPIC_API_KEY: 'also-set', BRAIN_PROVIDER: '',
    WA_TOKEN: '', WA_PHONE_NUMBER_ID: '', GREEN_ID_INSTANCE: '', D360_API_KEY: '', WAZZUP_API_KEY: '', WA_PROVIDER: '' });
  const config = require('../src/config');
  ok(config.useOpenAI() && !config.mockBrain() && config.openai.model === 'gpt-5.6-sol', 'ключ OpenAI включает мозг через OpenAI, модель по умолчанию gpt-5.6-sol');
  const { db } = require('../src/db'); const brain = require('../src/brain');
  db.prepare(`INSERT INTO contacts(id, phone, name, stage) VALUES(1,'77010000001','Айдар','replied')`).run();
  db.prepare(`INSERT INTO messages(contact_id, direction, author, text) VALUES(1,'out','bot','Добрый день, Айдар!'),(1,'in','client','сколько стоит?')`).run();
  const c = db.prepare('SELECT * FROM contacts WHERE id = 1').get();
  const out = await brain.think({ contact: c, slots: [], scenarioKey: 'sales' });
  const q = calls[0];
  ok(q.url === '/v1/responses' && q.auth === 'Bearer sk-test' && q.body.model === 'gpt-5.6-sol', 'запрос идёт на /v1/responses с ключом и моделью');
  ok(/Elevision/.test(q.body.instructions) && q.body.input.at(-1).role === 'user' && q.body.input.at(-1).content === 'сколько стоит?' && q.body.reasoning.effort === 'low', 'системный промпт и история переданы');
  ok(q.body.tools[0].type === 'function' && q.body.tools[0].name === 'respond' && q.body.tools[0].parameters.properties.messages && q.body.tool_choice.name === 'respond' && !('temperature' in q.body), 'функция respond описана и вызывается принудительно');
  ok(out.messages.length === 2 && out.stage === 'qualified' && out.action.type === 'none' && out.fields.need === 'реклама', 'ответ модели разобран в решение бота');
  mode = 'no_effort'; const n = calls.length; const o2 = await brain.think({ contact: c, slots: [], scenarioKey: 'sales' });
  ok(o2.messages.length === 2 && calls.length === n + 2 && !('reasoning' in calls.at(-1).body), 'модель не принимает рассуждение с функциями — параметр убран, запрос повторён');
  mode = '429'; const o3 = await brain.think({ contact: c, slots: [], scenarioKey: 'sales' });
  ok(o3.messages.length === 2, 'временная ошибка 429 — бот повторил запрос');
  mode = '401'; let err; try { await brain.think({ contact: c, slots: [], scenarioKey: 'sales' }); } catch (e) { err = e; }
  ok(err && /401/.test(err.message) && /Incorrect API key/.test(err.message), 'неверный ключ даёт понятную ошибку без бесконечных повторов');
  console.log(`\nПроверки OpenAI пройдены: ${passed}`); process.exit(0);
})().catch(e => { console.error('✗', e.message, e.stack.split('\n')[1]); process.exit(1); });
