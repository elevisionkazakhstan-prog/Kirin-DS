// Автопроверка логики в песочнице: node test/run.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'evbot-'));
delete process.env.WA_TOKEN; delete process.env.ANTHROPIC_API_KEY;
const { db, setSetting } = require('../src/db');
const engine = require('../src/engine');
const importer = require('../src/importer');
const { normalizePhone } = require('../src/util');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; console.log('✓', m); };

(async () => {
  ok(normalizePhone('8 (701) 123-45-67') === '77011234567', 'телефон 8… приводится к 7…');
  ok(normalizePhone('+7 702 222 33 44') === '77022223344', 'телефон +7 приводится');
  ok(normalizePhone('123') === null, 'короткий номер отбрасывается');

  db.prepare(`INSERT INTO managers(name, work_days, work_from, work_to) VALUES('Тест','1,2,3,4,5,6,7','00:00','23:59')`).run();
  const r = importer.importList({ name: 'T', text: 'Телефон;Имя;Компания\n87011112233;Айдар;Lexus\n87011112244;Мария;Karcher\nплохой;x;y' });
  ok(r.added === 2 && r.skipped_bad === 1, 'импорт: 2 добавлено, 1 плохой номер');
  const r2 = importer.importList({ name: 'T2', text: 'Телефон\n87011112233' });
  ok(r2.skipped_active === 0 && r2.updated === 1, 'повторный номер не дублируется');

  db.prepare(`INSERT INTO campaigns(name, list_id, scenario, chain, daily_limit, status) VALUES('К',1,'sales',?,10,'running')`)
    .run(JSON.stringify([{ day: 0, template: 'cold_1' }, { day: 2, template: 'cold_2' }]));
  await engine.campaignTick(); await sleep(1100); await engine.campaignTick();
  const contacted = db.prepare(`SELECT COUNT(*) n FROM contacts WHERE stage = 'contacted'`).get().n;
  ok(contacted >= 1, 'кампания пишет первым шаблоном');
  const c = db.prepare(`SELECT * FROM contacts WHERE stage = 'contacted' LIMIT 1`).get();
  ok(c.next_touch_at, 'следующее касание запланировано');

  await engine.recordInbound({ from: c.phone, id: 'm1', text: 'а сколько стоит?' });
  ok(db.prepare('SELECT next_touch_at FROM contacts WHERE id = ?').get(c.id).next_touch_at === null, 'ответ клиента останавливает цепочку');
  await engine.replyTo(c.id); await sleep(3000); await engine.flushOutbox();
  const outs = db.prepare(`SELECT * FROM messages WHERE contact_id = ? AND direction = 'out' AND author = 'bot' AND template IS NULL`).all(c.id);
  ok(outs.length >= 1, 'бот ответил на входящее');
  ok(outs.every(m => !/—|«|»/.test(m.text)), 'в ответах нет длинного тире и ёлочек');

  await engine.recordInbound({ from: c.phone, id: 'm2', text: 'давайте, подходит' });
  await engine.replyTo(c.id); await sleep(3000); await engine.flushOutbox();
  const meet = db.prepare('SELECT * FROM meetings WHERE contact_id = ?').get(c.id);
  ok(meet && meet.manager_id, 'встреча назначена и закреплена за менеджером');
  ok(db.prepare('SELECT stage FROM contacts WHERE id = ?').get(c.id).stage === 'meeting_set', 'стадия «Встреча назначена»');

  await engine.meetingOutcome(meet.id, 'no_show');
  ok(db.prepare('SELECT stage FROM contacts WHERE id = ?').get(c.id).stage === 'qualified', 'неявка возвращает клиента боту для переноса');

  const stopPhone = c.phone === '77011112244' ? '77011112233' : '77011112244';
  await engine.recordInbound({ from: stopPhone, id: 'm3', text: 'Стоп' });
  const o = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(stopPhone);
  ok(o.opted_out === 1 && o.stage === 'optout', '«стоп» сразу отписывает');
  await engine.campaignTick();
  const before = db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND direction = 'out'`).get(o.id).n; await sleep(1100); await engine.campaignTick();
  ok(db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND direction = 'out'`).get(o.id).n === before, 'после «стоп» холодные не уходят');

  await engine.recordInbound({ from: '77019998877', id: 'm4', text: 'Здравствуйте, увидел рекламу в лифте', profileName: 'Нурлан' });
  const inb = db.prepare(`SELECT * FROM contacts WHERE phone = '77019998877'`).get();
  ok(inb && inb.stage === 'replied' && inb.name === 'Нурлан', 'входящий от нового номера создаёт карточку');

  await engine.recordInbound({ from: '77019998877', id: 'm4', text: 'дубль' });
  ok(db.prepare(`SELECT COUNT(*) n FROM messages WHERE contact_id = ?`).get(inb.id).n === 1, 'дубль вебхука не записывается дважды');

  setSetting('bot_enabled', false);
  await engine.replyTo(inb.id);
  ok(db.prepare(`SELECT COUNT(*) n FROM outbox WHERE contact_id = ?`).get(inb.id).n === 0, 'выключенный бот не отвечает');

  console.log(`\nВсе проверки пройдены: ${passed}`);
  process.exit(0);
})().catch(e => { console.error('✗', e.message); process.exit(1); });
