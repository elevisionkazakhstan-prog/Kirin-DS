// Сквозная проверка пути через GREEN-API: node test/integrationGreen.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };
const calls = [], queue = []; let rid = 100, settings = { webhookUrl: 'https://old.example/hook', incomingWebhook: 'no' };
let script = () => ({ messages: ['Добрый день', 'Чем могу помочь?'], stage: 'replied', action: { type: 'none' } });
const mock = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  let body = null; try { body = b ? JSON.parse(b) : null; } catch { body = { raw: b.slice(0, 400) }; } calls.push({ method: req.method, url: req.url, body }); res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/messages') return res.end(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input: script() }] }));
  const m = req.url.match(/^\/waInstance7103\/(\w+)\/TOKEN(.*)$/);
  if (!m) { res.statusCode = 401; return res.end('{}'); }
  if (m[1] === 'receiveNotification') return res.end(queue.length ? JSON.stringify(queue[0]) : 'null');
  if (m[1] === 'deleteNotification') { const i = queue.findIndex(q => '/' + q.receiptId === m[2]); if (i >= 0) queue.splice(i, 1); return res.end(JSON.stringify({ result: i >= 0 })); }
  if (m[1] === 'sendMessage') return res.end(JSON.stringify({ idMessage: 'GA' + Math.random().toString(36).slice(2) }));
  if (m[1] === 'sendFileByUpload') return res.end(JSON.stringify({ idMessage: 'GF' + Math.random().toString(36).slice(2), urlFile: 'https://x/y' }));
  if (m[1] === 'sendInteractiveButtonsReply') return res.end(JSON.stringify({ idMessage: 'GB' + Math.random().toString(36).slice(2) }));
  if (m[1] === 'checkWhatsapp') return res.end(JSON.stringify({ existsWhatsapp: !/0404$/.test(String(body.phoneNumber)) }));
  if (m[1] === 'getStateInstance') return res.end(JSON.stringify({ stateInstance: 'authorized' }));
  if (m[1] === 'getSettings') return res.end(JSON.stringify(settings));
  if (m[1] === 'setSettings') { settings = { ...settings, ...body }; return res.end(JSON.stringify({ saveSettings: true })); }
  res.statusCode = 404; res.end('{}');
}); });
const push = body => queue.push({ receiptId: ++rid, body });
const incoming = (chatId, text, id = 'IN' + Math.random(), extra = {}) => push({ typeWebhook: 'incomingMessageReceived', instanceData: { idInstance: 7103, wid: '77000000000@c.us', typeInstance: 'whatsapp' }, timestamp: 1, idMessage: id,
  senderData: { chatId, sender: chatId, senderName: 'Айдар', senderContactName: '' }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: text } }, ...extra });
(async () => {
  await new Promise(r => mock.listen(0, r)); const mp = mock.address().port;
  Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'evga-')), MEDIA_DIR: (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'evmd-')); fs.writeFileSync(path.join(d, 'video-kak-rabotaet.mp4'), 'x'); return d; })(), GREEN_ID_INSTANCE: '7103', GREEN_API_TOKEN: 'TOKEN', GREEN_API_URL: `http://127.0.0.1:${mp}`,
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_API_URL: `http://127.0.0.1:${mp}`, ADMIN_PASSWORD: '', WA_TOKEN: '', WA_PHONE_NUMBER_ID: '', WA_PROVIDER: '', D360_API_KEY: '', WAZZUP_API_KEY: '', TELEGRAM_BOT_TOKEN: '' });
  const config = require('../src/config');
  ok(config.isGreen() && !config.sandbox(), 'idInstance и токен включают боевой режим через GREEN-API');
  const { db, setSetting, getSetting } = require('../src/db');
  const { app, tick, greenStep } = require('../src/server'); const engine = require('../src/engine'); const green = require('../src/greenapi');
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  setSetting('schedule', { ...getSetting('schedule'), send_days: [1,2,3,4,5,6,7], send_from: '00:00', send_to: '23:59', reply_from: '00:00', reply_to: '23:59', reply_delay_min: 0, reply_delay_max: 0, typing_ms_per_char: 1, gap_between_sends_sec: 0 });
  db.prepare(`INSERT INTO managers(name, work_days, work_from, work_to) VALUES('М','1,2,3,4,5,6,7','00:00','23:59')`).run();
  const C = phone => db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
  const drain = async () => { while (await greenStep(green, 5)); };
  const settle = async (n = 4) => { for (let i = 0; i < n; i++) { await tick(); await sleep(1200); } };

  ok(await green.ensureSettings() === true && settings.webhookUrl === '' && settings.incomingWebhook === 'yes' && settings.outgoingMessageWebhook === 'yes', 'настройки инстанса выставлены: адрес вебхука очищен, входящие включены');
  ok(await green.ensureSettings() === false, 'повторно настройки не трогаются (инстанс не перезапускается зря)');
  ok(await greenStep(green, 5) === false, 'пустая очередь уведомлений обрабатывается спокойно');

  // входящее → ответ
  incoming('77015550001@c.us', 'Здравствуйте, хочу рекламу в лифтах', 'IN1');
  incoming('120363000000000000@g.us', 'сообщение в группе');
  push({ typeWebhook: 'incomingMessageReceived', idMessage: 'IN-img', senderData: { chatId: '77015550002@c.us', senderName: 'Мария' }, messageData: { typeMessage: 'imageMessage', fileMessageData: { caption: 'наш логотип' } } });
  push({ typeWebhook: 'incomingMessageReceived', idMessage: 'IN-ext', senderData: { chatId: '77015550003@c.us', senderName: 'Ержан' }, messageData: { typeMessage: 'extendedTextMessage', extendedTextMessageData: { text: 'сколько стоит?' } } });
  await drain();
  ok(queue.length === 0, 'каждое уведомление удалено из очереди после обработки');
  ok(C('77015550001') && C('77015550001').name === 'Айдар' && C('77015550001').wa_chat === '77015550001@c.us', 'входящее создало карточку с именем и идентификатором чата');
  ok(db.prepare('SELECT COUNT(*) n FROM contacts').get().n === 3, 'сообщение из группы проигнорировано');
  ok(db.prepare(`SELECT text FROM messages WHERE wa_id = 'IN-img'`).get().text === '[клиент прислал фото] наш логотип' && db.prepare(`SELECT text FROM messages WHERE wa_id = 'IN-ext'`).get().text === 'сколько стоит?', 'фото с подписью и расширенный текст разобраны');
  await settle(5);
  const sent = calls.filter(c => /sendMessage/.test(c.url) && c.body.chatId === '77015550001@c.us');
  ok(sent.length === 2 && sent[0].body.message === 'Добрый день' && sent[0].url === '/waInstance7103/sendMessage/TOKEN', 'ответ ушёл двумя сообщениями через sendMessage по контракту');
  const our = db.prepare(`SELECT wa_id FROM messages WHERE direction = 'out' AND contact_id = ? LIMIT 1`).get(C('77015550001').id).wa_id;
  push({ typeWebhook: 'outgoingMessageStatus', chatId: '77015550001@c.us', idMessage: our, status: 'read', sendByApi: true }); await drain();
  ok(db.prepare('SELECT status FROM messages WHERE wa_id = ?').get(our).status === 'read', 'статус «прочитано» обновился');

  // встреча и напоминание без шаблона
  const { freeSlots } = require('../src/slots'); const s = freeSlots(4);
  script = () => ({ messages: ['Записал'], stage: 'meeting_set', action: { type: 'book_meeting', slot: s[0].iso, format: 'online' } });
  incoming('77015550001@c.us', 'давайте'); await drain(); await settle();
  ok(C('77015550001').stage === 'meeting_set', 'встреча назначена');
  db.prepare(`UPDATE contacts SET last_inbound_at = '2026-01-01T00:00:00.000Z' WHERE phone = '77015550001'`).run();
  const before = calls.filter(c => /sendMessage/.test(c.url)).length;
  const okSend = await engine.sendTemplateNow(C('77015550001'), 'meeting_reminder', { when: 'завтра в 11:00' });
  const last = calls.filter(c => /sendMessage/.test(c.url)).at(-1);
  ok(okSend && calls.filter(c => /sendMessage/.test(c.url)).length === before + 1 && /Напоминаю о встрече с Elevision завтра в 11:00/.test(last.body.message), 'напоминание тому, кто писал нам, уходит обычным текстом (без правила 24 часов)');

  // рассылка по базе через GREEN-API: с ограничениями
  const imp = require('../src/importer').importList({ name: 'L', text: 'Телефон;Имя\n87025550001;Холодный\n87020000404;Без Ватсапа\n87025550002;Второй' });
  const r1 = await fetch(base + '/api/campaigns', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'К', list_id: imp.list_id, daily_limit: 2, start: true }) });
  ok(r1.status === 200, 'кампания по базе запускается через GREEN-API');
  const n0 = calls.filter(c => /sendMessage/.test(c.url)).length;
  await engine.campaignTick(); await engine.campaignTick();
  ok(calls.filter(c => /sendMessage/.test(c.url)).length === n0 + 1 && C('77025550001').stage === 'contacted', 'первые сообщения уходят не чаще одного в минуту');
  process.env.GREEN_NO_MIN_GAP = '1';
  for (let i = 0; i < 5; i++) { await engine.campaignTick(); await sleep(30); }
  ok(C('77020000404').stage === 'lost' && !calls.some(c => /sendMessage/.test(c.url) && /77020000404/.test(c.body.chatId)), 'номер без WhatsApp пропущен');
  ok(C('77025550002').stage === 'contacted' && /Меня зовут Асхат/.test(calls.filter(c => /sendMessage/.test(c.url)).at(-1).body.message), 'следующий контакт получил первое сообщение по скрипту');
  db.prepare(`INSERT INTO contacts(phone, name, list_id) VALUES('77025550003','Третий',?)`).run(imp.list_id);
  for (let i = 0; i < 4; i++) { await engine.campaignTick(); await sleep(30); }
  ok(C('77025550003').stage === 'new', 'дневной лимит кампании соблюдается');
  db.prepare(`UPDATE contacts SET next_touch_at = '2020-01-01T00:00:00.000Z' WHERE phone = '77025550001'`).run();
  const n2 = calls.filter(c => /sendMessage/.test(c.url)).length; for (let i = 0; i < 3; i++) { await engine.campaignTick(); await sleep(30); }
  ok(calls.filter(c => /sendMessage/.test(c.url)).length === n2, 'молчащему человеку бот повторно не пишет');
  db.prepare(`UPDATE campaigns SET status = 'paused'`).run();
  db.prepare(`INSERT INTO contacts(phone, name) VALUES('77025550004','Ручной')`).run();
  const n1 = calls.filter(c => /sendMessage/.test(c.url)).length;
  const r3 = await fetch(base + `/api/contacts/${C('77025550004').id}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  ok(r3.status === 200 && (await r3.json()).ok && calls.filter(c => /sendMessage/.test(c.url)).length === n1 + 1 && C('77025550004').stage === 'contacted', 'кнопка «Написать первым» отправляет первое сообщение одному контакту');

  // менеджер ответил с телефона → бот замолкает
  push({ typeWebhook: 'outgoingMessageReceived', idMessage: 'PHONE1', senderData: { chatId: '77015550003@c.us', sender: '77000000000@c.us', senderName: 'Elevision' }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: 'Это Арсен, сейчас наберу' } } });
  await drain(); await sleep(8600);
  ok(C('77015550003').bot_paused === 1, 'менеджер ответил с телефона: бот в этом диалоге на паузе');

  // «стоп», нет аккаунта, состояние номера
  incoming('77015550002@c.us', 'Стоп'); await drain();
  ok(C('77015550002').opted_out === 1, '«стоп» отписывает');
  const m2 = db.prepare(`SELECT wa_id FROM messages WHERE contact_id = ? AND direction = 'out' ORDER BY id DESC LIMIT 1`).get(C('77015550002').id).wa_id;
  push({ typeWebhook: 'outgoingMessageStatus', chatId: '77015550002@c.us', idMessage: m2, status: 'noAccount', sendByApi: true });
  push({ typeWebhook: 'stateInstanceChanged', stateInstance: 'notAuthorized' }); await drain();
  ok(db.prepare('SELECT status FROM messages WHERE wa_id = ?').get(m2).status === 'failed', 'статус noAccount помечает сообщение недоставленным');
  const ov = await (await fetch(base + '/api/overview')).json();
  ok(ov.mode.waState === 'notAuthorized' && ov.mode.provider === 'GREEN-API' && ov.mode.greenLimits === true, 'панель видит, что номер отключился от GREEN-API');
  // фото и видео: бот отправляет файл из папки media один раз
  const old = script; script = () => ({ messages: ['Вот как это выглядит', 'Как думаете, там ваша аудитория?'], media: ['video-kak-rabotaet.mp4', 'net-takogo.mp4'], stage: 'replied', action: { type: 'none' } });
  incoming('77015550009@c.us', 'Расскажите подробнее'); await drain(); await settle(5);
  const f1 = calls.filter(c => /sendFileByUpload/.test(c.url));
  ok(f1.length === 1 && /video-kak-rabotaet\.mp4/.test(f1[0].body.raw) && /77015550009@c\.us/.test(f1[0].body.raw), 'видео из папки media ушло клиенту, несуществующий файл пропущен');
  ok(/video-kak-rabotaet\.mp4[^\n]*\(уже отправлен/.test(require('../src/prompt').buildSystemPrompt({ contact: C('77015550009'), slots: [], scenarioKey: 'sales' })), 'бот видит в подсказке, что файл уже отправлен');
  incoming('77015550009@c.us', 'Ещё раз пришлите'); await drain(); await settle(5);
  ok(calls.filter(c => /sendFileByUpload/.test(c.url)).length === 1, 'тот же файл повторно не отправляется');
  script = old;
  // «печатает…», кнопки и проверка номера
  ok(calls.filter(c => /sendMessage/.test(c.url)).every(c => c.body.typingTime >= 1000 && c.body.typingTime <= 2500), 'каждое сообщение уходит с индикатором «печатает…» 1–2,5 секунды');
  const old2 = script; script = () => ({ messages: ['Давайте встретимся', 'Когда удобно?'], buttons: ['Пт 11:00', 'Пн 15:00', 'Другое время'], stage: 'qualified', action: { type: 'none' } });
  incoming('77015550010@c.us', 'Интересно'); await drain(); await settle(5);
  const bt = calls.filter(c => /sendInteractiveButtonsReply/.test(c.url));
  ok(bt.length === 1 && bt[0].body.body === 'Когда удобно?' && bt[0].body.buttons.length === 3 && bt[0].body.buttons[0].buttonText === 'Пт 11:00', 'кнопки выбора уходят с последним сообщением');
  script = () => ({ messages: ['Записал на пятницу'], stage: 'qualified', action: { type: 'none' } });
  push({ typeWebhook: 'incomingMessageReceived', idMessage: 'IN-btn', senderData: { chatId: '77015550010@c.us', senderName: 'Айдар' }, messageData: { typeMessage: 'interactiveButtonsResponse', interactiveButtonsResponse: { selectedId: '1', selectedDisplayText: 'Пт 11:00' } } });
  await drain(); await settle(4);
  ok(db.prepare(`SELECT text FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC`).get(C('77015550010').id).text === 'Пт 11:00', 'нажатие кнопки приходит боту как текст ответа');
  script = old2;
  db.prepare(`INSERT INTO contacts(phone, name) VALUES('77030000404','Нет Ватсапа')`).run();
  const r4 = await fetch(base + `/api/contacts/${C('77030000404').id}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ consent: true }) });
  ok(r4.status === 400 && /нет WhatsApp/.test((await r4.json()).error), 'номеру без WhatsApp бот первым не пишет');
  console.log(`\nПроверки GREEN-API пройдены: ${passed}`); process.exit(0);
})().catch(e => { console.error('✗', e.message, e.stack.split('\n')[1]); process.exit(1); });
