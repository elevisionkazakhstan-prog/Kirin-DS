const net = require('../src/leads/net');
const lpr = require('../src/leads/lpr');
const core = require('../src/leads/core');
const CONF = require('../config/leads.json');
(async () => {
  const http = new net.Http({ userAgent: CONF.defaults.user_agent, delayMs: 300 });
  const c = core.newCompany('BI Group', 'Алматы');
  c.website = process.argv[2];
  c.niche = 'developers';
  const t0 = Date.now();
  const log = await lpr.research(http, c, { niche: 'developers', area: 1, timeout: 20000 });
  console.log(JSON.stringify(log, null, 1));
  console.log('people:', c.people.map(p => [p.name, p.position, p.role, p.phone, p.email, p.email_guess || '', p.current, (p.source || '').slice(0, 60)].join(' | ')).join('\n'));
  console.log('lpr:', c.lpr);
  console.log('sec', (Date.now() - t0) / 1000);
})();
