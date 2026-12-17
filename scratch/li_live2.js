const li = require('../src/leads/linkedin'); const net = require('../src/leads/net');
(async () => {
  const http = new net.Http({ delayMs: 0 });
  const qs = [
    'site:linkedin.com/in "BI Group" маркетинг',
    '"BI Group" директор по маркетингу linkedin',
    'site:linkedin.com/in "bingroup.kz"',
    'BI Group маркетинг Алматы linkedin.com/in',
  ];
  for (const q of qs) {
    const r = await li.searchWeb(http, q, { keys: {}, timeout: 12000 });
    console.log('\nQ:', q, '->', r.engine, r.results.length);
    console.log(r.results.slice(0, 4).map(x => '  ' + x.title + ' | ' + x.url).join('\n'));
  }
})();
