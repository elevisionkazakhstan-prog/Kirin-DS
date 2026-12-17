const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
async function get(url, h = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru,en;q=0.8', ...h } });
  return { status: r.status, t: await r.text() };
}
const q = 'site:linkedin.com/in "BI Group"';
(async () => {
  // bing: parse
  let r = await get('https://www.bing.com/search?q=' + encodeURIComponent(q));
  const blocks = r.t.split(/<li class="b_algo"/).slice(1);
  console.log('bing blocks', blocks.length);
  for (const b of blocks.slice(0, 5)) {
    const h2 = (b.match(/<h2[^>]*>([\s\S]*?)<\/h2>/) || [])[1] || '';
    const u = (b.match(/[?&]u=a1([A-Za-z0-9_-]+)/) || [])[1];
    let url = ''; try { url = Buffer.from(u, 'base64').toString('utf8'); } catch {}
    console.log('  -', h2.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100), '|', url);
  }
  const engines = {
    brave: 'https://search.brave.com/search?q=' + encodeURIComponent(q),
    mojeek: 'https://www.mojeek.com/search?q=' + encodeURIComponent(q),
    ddglite: 'https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(q),
    searx: 'https://searx.be/search?q=' + encodeURIComponent(q) + '&format=json',
    startpage: 'https://www.startpage.com/sp/search?query=' + encodeURIComponent(q),
    marginalia: 'https://search.marginalia.nu/search?query=' + encodeURIComponent(q),
  };
  for (const [n, url] of Object.entries(engines)) {
    try { const x = await get(url); const li = (x.t.match(/linkedin\.com\/in\/[A-Za-z0-9\-_%]+/g) || []); console.log(n, x.status, x.t.length, 'li:', [...new Set(li)].slice(0, 4).join(' ')); require('fs').writeFileSync(__dirname + '/probe2_' + n + '.html', x.t); }
    catch (e) { console.log(n, 'ERR', e.message); }
  }
  // linkedin profile page direct
  for (const [n, url] of [['li-profile', 'https://www.linkedin.com/in/williamhgates'], ['li-pub', 'https://kz.linkedin.com/in/williamhgates']]) {
    try {
      const ctl = new AbortController(); setTimeout(() => ctl.abort(), 15000);
      const x = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA, 'Accept-Language': 'en', 'Accept': 'text/html' } });
      const t = await x.text();
      console.log(n, x.status, t.length, (t.match(/<title>[^<]*/) || [''])[0].slice(0, 90), (t.match(/og:description[^>]*content="([^"]{0,200})/) || [])[1]);
    } catch (e) { console.log(n, 'ERR', e.message); }
  }
})();
