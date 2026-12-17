const core = require('../src/leads/core'); const li = require('../src/leads/linkedin'); const net = require('../src/leads/net');
(async () => {
  const http = new net.Http({ delayMs: 0 });
  for (const [name, site] of [['BI Group', 'bingroup.kz'], ['Инвитро Казахстан', 'invitro.kz']]) {
    const c = core.newCompany(name, 'Алматы'); c.website = site;
    const r = await li.searchProfiles(http, c, { keys: {}, maxQueries: 4, timeout: 12000 });
    console.log('\n==', name, JSON.stringify(r.log));
    console.log(r.people.slice(0, 8).map(p => `  ${p.name} | ${p.position} | ${p.role} | conf ${p.confidence} | ${p.linkedin}`).join('\n') || '  нет людей');
  }
})();
