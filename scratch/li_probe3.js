'use strict';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const q = encodeURIComponent('site:linkedin.com/in "BI Group" маркетинг');
const targets = {
  bingrss: `https://www.bing.com/search?q=${q}&format=rss`,
  ddghtml: `https://html.duckduckgo.com/html/?q=${q}`,
  ddglite: `https://lite.duckduckgo.com/lite/?q=${q}`,
  googb: `https://www.google.com/search?q=${q}&gbv=1&num=20`,
  googudm: `https://www.google.com/search?q=${q}&udm=14&hl=ru`,
  mojeek: `https://www.mojeek.com/search?q=${q}`,
  brave: `https://search.brave.com/search?q=${q}`,
  yandex: `https://yandex.kz/search/?text=${q}`,
  startpage: `https://www.startpage.com/sp/search?query=${q}`,
  ecosia: `https://www.ecosia.org/search?q=${q}`,
};
(async () => {
  await Promise.all(Object.entries(targets).map(async ([k, url]) => {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru,en;q=0.8' }, signal: ctl.signal });
      clearTimeout(t);
      const b = await r.text();
      const li = [...new Set((b.match(/linkedin\.com\/(in|company)\/[A-Za-z0-9_%\-\.]+/g) || []))];
      const titles = [...b.matchAll(/<title[^>]*>([^<]{0,80})/g)].map(m => m[1]).slice(0, 1);
      console.log(k, r.status, b.length, 'li:', li.length, li.slice(0, 3).join(' '), '|', titles.join(''));
    } catch (e) { console.log(k, 'ERR', e.message); }
  }));
})();
