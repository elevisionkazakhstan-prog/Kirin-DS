// Живой прогон по списку компаний: node scratch/run_list_live.js developers 14
const fs = require('fs');
const path = require('path');
const leads = require('../src/leads');
(async () => {
  const [niche = 'developers', limit = '14'] = process.argv.slice(2);
  const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '../data-demo/developers_almaty.json'), 'utf8'));
  const items = demo.companies.slice(0, Number(limit)).map(c => ({ name: c.name, website: c.website || '', phones: c.phones || [], address: c.address || '' }));
  const { id } = leads.startSearch({ niche, city: 'Алматы', limit: Number(limit), list_text: JSON.stringify(items) });
  console.log('search id', id);
  for (;;) {
    await new Promise(r => setTimeout(r, 5000));
    const s = leads.search(id);
    console.log(new Date().toISOString().slice(11, 19), s.status, '|', s.step, '|', s.done_n + '/' + s.total_n, '|', s.error || '');
    if (s.status === 'done' || s.status === 'error') {
      console.log('--- лог ---\n' + s.log);
      break;
    }
  }
  const rows = leads.list({ niche });
  console.log('лидов в базе:', rows.length);
  for (const r of rows) {
    const j = leads.get(r.id) || {};
    const l = j.lpr || {};
    console.log(`${r.name} | ${r.website || '-'} | ${r.grade} | ${l.status || '-'} | ${l.main_name || '-'} | ${l.main_position || l.main_role || '-'} | ${l.main_phone || '-'} | ${l.main_email || l.main_email_guess || '-'} | людей ${(j.people || []).length}`);
  }
  process.exit(0);
})();
