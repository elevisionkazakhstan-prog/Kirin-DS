const core = require('../src/leads/core'); const li = require('../src/leads/linkedin'); const net = require('../src/leads/net');
(async () => {
  const http = new net.Http({ delayMs: 0 });
  const c = core.newCompany('BI Group', 'Алматы'); c.website = 'bingroup.kz';
  const q = li.buildQueries(c);
  for (const it of q) {
    const r = await li.searchWeb(http, it.q, { keys: {}, timeout: 12000 });
    console.log('\nQ:', it.kind, it.q, '->', r.engine, r.results.length);
    for (const x of r.results.slice(0, 5)) console.log('   ', JSON.stringify(x).slice(0, 300));
    if (r.results.length) break;
  }
})();
