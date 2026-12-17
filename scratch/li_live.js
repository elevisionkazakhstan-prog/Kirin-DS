const core = require('../src/leads/core'); const li = require('../src/leads/linkedin'); const net = require('../src/leads/net');
(async () => {
  const http = new net.Http({ delayMs: 0, timeout: 12000 });
  const c = core.newCompany('BI Group', 'Алматы'); c.website = 'bingroup.kz';
  const t = Date.now();
  const r = await li.searchProfiles(http, c, { keys: {}, maxQueries: 2, timeout: 12000 });
  console.log('ms', Date.now() - t, JSON.stringify(r.log));
  console.log(r.people.map(p => `${p.name} | ${p.position} | ${p.role} | ${p.linkedin}`).join('\n'));
})();
