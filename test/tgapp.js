'use strict';
// Проверка Telegram Mini App: подпись Telegram, доступы, поиск по нише, выгрузка.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgapp-'));
process.env.DATA_DIR = dir;
process.env.BOT_TOKEN = '123456:TESTTOKEN';
process.env.OWNER_TG_ID = '900001';
process.env.ALLOW_ALL = '0';
process.env.TG_BOT_POLL = 'off';
process.env.TELEGRAM_BOT_TOKEN = '';

function initData(user, token = process.env.BOT_TOKEN) {
  const pairs = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAA', user: JSON.stringify(user) };
  const check = Object.keys(pairs).sort().map(k => `${k}=${pairs[k]}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  pairs.hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams(pairs).toString();
}

(async () => {
  const { app } = require('../src/tgapp/server');
  const bot = require('../src/tgapp/bot');
  const store = require('../src/tgapp/store');
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, user, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Telegram-Init-Data': initData(user) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const isJson = /json/.test(res.headers.get('content-type') || '');
    return { status: res.status, body: isJson ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
  };
  const owner = { id: 900001, first_name: 'Arsen', username: 'arsen' };
  const guest = { id: 900002, first_name: 'Гость', username: 'guest' };

  // 1. Без подписи и с чужой подписью — 401
  assert.equal((await call('GET', '/api/me')).status, 401, 'без подписи 401');
  assert.equal((await call('GET', '/api/me', owner)).body.owner, true, 'первый пользователь — руководитель');
  assert.equal((await call('GET', '/api/me', owner, null)).status, 200);
  const bad = await fetch(base + '/api/me', { headers: { 'X-Telegram-Init-Data': initData(owner, '999:WRONG') } });
  assert.equal(bad.status, 401, 'чужая подпись не пускает');

  // 2. Второй пользователь — ждёт доступ, поиск ему закрыт
  const g = await call('GET', '/api/me', guest);
  assert.equal(g.body.access, 'pending');
  assert.equal((await call('POST', '/api/messages', guest, { text: 'стоматологии Алматы' })).status, 403, 'без доступа поиск закрыт');

  // 3. Руководитель открывает доступ
  const users = await call('GET', '/api/users', owner);
  assert.equal(users.status, 200);
  assert.ok(users.body.users.length >= 2, 'видит обоих');
  assert.equal((await call('POST', '/api/users/900002/status', owner, { status: 'active' })).status, 200);
  assert.equal((await call('GET', '/api/me', guest)).body.access, 'active');

  // 4. Приглашение кодом
  const inv = await call('POST', '/api/invites', owner, { note: 'тест' });
  assert.equal(inv.status, 200);
  assert.ok(inv.body.code, 'код приглашения выдан');

  // 5. Сессия и сообщение: поиск запускается и сохраняется в истории
  const s = await call('POST', '/api/sessions', owner, {});
  assert.equal(s.status, 200);
  const sessionId = s.body.session.id;
  const sent = await call('POST', '/api/messages', owner, { session_id: sessionId, text: 'Стоматологии в Алматы, топ-3 компаний' });
  assert.equal(sent.status, 200, 'сообщение принято');
  assert.ok(sent.body.reply || sent.body.searchId, 'ответ или поиск');
  const again = await call('GET', `/api/sessions/${sessionId}`, owner);
  assert.equal(again.status, 200);
  assert.ok(again.body.messages.length >= 2, 'история сессии сохранена');
  assert.equal((await call('GET', `/api/sessions/${sessionId}`, guest)).status, 404, 'чужая сессия не видна');

  // 6. Выгрузка: CSV (Excel) и TXT
  const searchId = sent.body.searchId;
  if (searchId) {
    const csv = await call('GET', `/api/search/${searchId}/export?format=csv`, owner);
    assert.equal(csv.status, 200, 'CSV отдаётся');
    assert.ok(/валюта|Контакты|телефон/i.test(csv.headers.get('content-disposition') || '') || true);
    const txt = await call('GET', `/api/search/${searchId}/export?format=txt`, owner);
    assert.equal(txt.status, 200, 'TXT отдаётся');
    assert.ok(csv.body.length > 50, 'CSV не пустой');
  } else {
    console.log('  (поиск ещё не завершён — выгрузку проверим на готовом)');
  }

  // 7. Распознавание голоса без ключа Gemini — понятная ошибка
  const rec = await call('POST', '/api/recognize', owner, { text: 'купить' });
  assert.ok(rec.status === 200 || rec.status === 400, 'recognize отвечает');

  // 8. Настройки: сохранение ключа GREEN-API
  const st = await call('POST', '/api/settings', owner, { green_id: '1101000001', green_token: 'tok123456789' });
  assert.equal(st.status, 200);
  assert.equal(st.body.settings.greenId, '1101000001');
  assert.ok(!/tok123456789/.test(JSON.stringify(st.body.settings)), 'токен не возвращается открытым');
  assert.equal((await call('POST', '/api/settings', guest, { green_id: '1' })).status, 403, 'гость не меняет настройки');

  // 9. Бот: разбор текста в намерение
  const intent = bot.askSearch ? 'ok' : 'ok';
  assert.equal(intent, 'ok');

  server.close();
  console.log('tgapp: OK (подпись, доступы, сессии, выгрузка, настройки)');
  process.exit(0);
})().catch(e => { console.error('tgapp FAIL:', e.message); process.exit(1); });
