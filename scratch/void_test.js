// Проверка сердечника: компания без ЛПР → очередь Void → прикрепляем отчёт Void → появляется ЛПР с номером.
const leads = require('../src/leads');
const { db } = require('../src/db');
(async () => {
  db.prepare("DELETE FROM leads WHERE name = 'Клиника Тест Void'").run();
  leads.startSearch({ niche: 'medical', city: 'Алматы', limit: 1, list_text: JSON.stringify([{ name: 'Клиника Тест Void', phones: [{ number: '+7 727 222 33 44', label: 'ресепшен' }], website: 'https://clinic-test.kz' }]) });
  for (let i = 0; i < 100 && !leads._idle(); i++) await new Promise(r => setTimeout(r, 300));
  const sr = leads.searches(1)[0]; console.log('поиск:', sr.status, sr.step, sr.error || '');
  const row = db.prepare("SELECT id, main_name, data FROM leads WHERE name = 'Клиника Тест Void'").get();
  const data = JSON.parse(row.data);
  console.log('1) до Void:', { id: row.id, main: row.main_name, lpr: data.lpr && data.lpr.status, people: (data.people || []).length });
  const q = leads.voidQueues({ niche: 'medical' });
  const mine = q.companies.find(x => x.company === 'Клиника Тест Void');
  console.log('2) в очереди Void:', !!mine, mine && mine.queries.map(x => x.q).join(' | '));
  const report = JSON.stringify({ data: { groups: { phones: { records: [{ 'ФИО': 'Алия Серикова', 'Телефон': '+77015554433', 'Дополнительная информация': 'директор по маркетингу' }] } } } });
  const r = await leads.attachVoidReport(row.id, { name: 'Алия Серикова', text: report, url: 'https://report.void.ltd/r/test' });
  const after = db.prepare("SELECT main_name, main_role, bot_phone, card FROM leads WHERE id = ?").get(row.id);
  console.log('3) после отчёта Void:', { person: r.person.name, phone: r.person.phone, lpr: r.lpr.status, main_name: after.main_name, main_role: after.main_role, bot_phone: after.bot_phone });
  const card = JSON.parse(after.card);
  console.log('4) карточка:', JSON.stringify(card.main));
  db.prepare("DELETE FROM leads WHERE name = 'Клиника Тест Void'").run();
})().catch(e => { console.error('ERR', e); process.exit(1); });
