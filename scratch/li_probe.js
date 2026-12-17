const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
async function get(url, h = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru,en;q=0.8', ...h } });
  const t = await r.text();
  return { status: r.status, len: t.length, t };
}
(async () => {
  const probes = [
    ['bing', 'https://www.bing.com/search?q=' + encodeURIComponent('site:linkedin.com/in "BI Group" маркетинг') + '&setlang=ru'],
    ['ddg', 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent('site:linkedin.com/in "BI Group" маркетинг')],
    ['google', 'https://www.google.com/search?q=' + encodeURIComponent('site:linkedin.com/in "BI Group" маркетинг') + '&hl=ru'],
    ['ya', 'https://yandex.ru/search/?text=' + encodeURIComponent('site:linkedin.com/in "BI Group" маркетинг')],
    ['li', 'https://www.linkedin.com/pub/dir?firstName=&lastName=&trk=people-guest_people-search-bar_search-submit'],
  ];
  for (const [name, url] of probes) {
    try {
      const r = await get(url);
      require('fs').writeFileSync(__dirname + '/probe_' + name + '.html', r.t);
      const li = (r.t.match(/linkedin\.com\/in\/[^"'<>? ]+/g) || []);
      console.log(name, r.status, r.len, 'li-links:', li.length, li.slice(0, 3).join(' '));
    } catch (e) { console.log(name, 'ERR', e.message); }
  }
})();
