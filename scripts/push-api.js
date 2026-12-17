'use strict';
// Push current git HEAD tree to GitHub through the REST API (no git protocol/DNS needed).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = '/home/hermes/el/elevision-sales-system';
const OWNER = 'elevisionkazakhstan-prog', REPO = 'Kirin-DS';
const TOKEN = process.env.GH_TOKEN;
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
const H = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'elevision-deploy' };
async function api(method, url, body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url.startsWith('http') ? url : API + url, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    const t = await res.text();
    if (res.ok) return t ? JSON.parse(t) : null;
    if (res.status >= 500 || res.status === 429) { await new Promise(r => setTimeout(r, 2000)); continue; }
    throw new Error(`${method} ${url}: ${res.status} ${t.slice(0, 300)}`);
  }
}
(async () => {
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n');
  console.log('файлов:', files.length);
  const blobs = new Map();
  let i = 0, done = 0;
  async function worker() {
    while (i < files.length) {
      const f = files[i++];
      const buf = fs.readFileSync(path.join(ROOT, f));
      const b = await api('POST', '/git/blobs', { content: buf.toString('base64'), encoding: 'base64' });
      blobs.set(f, b.sha);
      done++; if (done % 20 === 0) console.log('  blob', done);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  const tree = [];
  for (const f of files) {
    const st = fs.statSync(path.join(ROOT, f));
    const mode = (st.mode & 0o111) ? '100755' : '100644';
    tree.push({ path: f, mode, type: 'blob', sha: blobs.get(f) });
  }
  const t = await api('POST', '/git/trees', { tree });
  console.log('tree', t.sha);
  const msg = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const c = await api('POST', '/git/commits', { message: 'Elevision LPR: CRM + Mini App + Telegram bot + автодеплой', tree: t.sha });
  console.log('commit', c.sha);
  const ref = await api('GET', '/git/ref/heads/main').catch(() => null);
  if (ref) await api('PATCH', '/git/refs/heads/main', { sha: c.sha, force: true });
  else await api('POST', '/git/refs', { ref: 'refs/heads/main', sha: c.sha });
  console.log('PUSHED main =', c.sha);
})().catch(e => { console.error('ОШИБКА:', e.message); process.exit(1); });
