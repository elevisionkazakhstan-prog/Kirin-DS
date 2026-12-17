// Живой прогон ниши: node scratch/run_live.js medical "Алматы" 10
const leads = require('../src/leads');
(async () => {
  const [niche = 'medical', city = 'Алматы', limit = '10'] = process.argv.slice(2);
  const { id } = leads.startSearch({ niche, city, limit: Number(limit) });
  console.log('search id', id);
  for (;;) {
    await new Promise(r => setTimeout(r, 3000));
    const s = leads.search(id);
    console.log(s.status, '|', s.step, '|', s.done_n + '/' + s.total_n, '|', s.error || '');
    if (s.status === 'done' || s.status === 'error') {
      console.log('--- лог ---\n' + s.log);
      break;
    }
  }
  const rows = leads.list({ niche });
  console.log('лидов в базе:', rows.length);
  for (const r of rows) {
    const j = leads.get(r.id) || {};
    console.log(`${r.name} | ${r.website || '-'} | ${r.grade} | ${j.lpr?.status || '-'} | ${j.lpr?.main_name || '-'} | ${j.lpr?.main_role || '-'} | ${j.lpr?.main_phone || '-'} | ${j.lpr?.main_email || j.lpr?.main_email_guess || '-'}`);
  }
  process.exit(0);
})();
