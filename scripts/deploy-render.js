'use strict';
// Автодеплой на Render: GitHub репозиторий -> Render web service + диск -> env -> деплой.
// Нужны переменные окружения: GH_TOKEN, RENDER_API_KEY, TG_BOT_TOKEN (или BOT_TOKEN), OWNER_TG_ID.
// Запуск: source ~/.harness/secrets.env && node scripts/deploy-render.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GH_ORG = process.env.GH_ORG || 'elevisionkazakhstan-prog';
const REPO = process.env.REPO_NAME || 'elevision-lpr';
const SERVICE_NAME = process.env.SERVICE_NAME || 'elevision-lpr';
const BOT_USERNAME = process.env.BOT_USERNAME || process.env.TG_BOT_USERNAME || 'ElevisionLPRbot';
const OWNER_TG_ID = process.env.OWNER_TG_ID || '399824123';

const need = ['GH_TOKEN', 'RENDER_API_KEY', 'TG_BOT_TOKEN'];
for (const k of need) if (!process.env[k]) { console.error('Нет ' + k); process.exit(1); }

const GH = 'https://api.github.com';
async function gh(method, p, body) {
  const res = await fetch(GH + p, { method, headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'elevision-deploy' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`GitHub ${method} ${p}: ${res.status} ${text.slice(0, 300)}`);
  return data;
}
async function rd(method, p, body) {
  const res = await fetch('https://api.render.com/v1' + p, { method, headers: { Authorization: `Bearer ${process.env.RENDER_API_KEY}`, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`Render ${method} ${p}: ${res.status} ${text.slice(0, 400)}`);
  return data;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  // 1. GitHub repo
  let repo;
  try { repo = await gh('GET', `/repos/${GH_ORG}/${REPO}`); console.log('GitHub repo есть:', repo.html_url); }
  catch { repo = await gh('POST', `/orgs/${GH_ORG}/repos`, { name: REPO, private: true, auto_init: false }).catch(() => gh('POST', '/user/repos', { name: REPO, private: true })); console.log('GitHub repo создан:', repo.html_url); }
  // 2. push
  const remote = `https://x-access-token:${process.env.GH_TOKEN}@github.com/${GH_ORG}/${REPO}.git`;
  try { execFileSync('git', ['remote', 'remove', 'origin'], { cwd: ROOT, stdio: 'ignore' }); } catch {}
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: ROOT, stdio: 'inherit' });
  execFileSync('git', ['branch', '-M', 'main'], { cwd: ROOT, stdio: 'inherit' });
  execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: ROOT, stdio: 'inherit' });
  console.log('Код залит на GitHub');

  // 3. Render service
  let svc = null;
  const existing = await rd('GET', '/services?limit=100');
  const list = Array.isArray(existing) ? existing : [];
  for (const it of list) { const s = it.service || it; if (s.name === SERVICE_NAME) { svc = s; break; } }
  if (!svc) {
    const owners = await rd('GET', '/owners');
    const owner = (owners[0] && (owners[0].owner || owners[0])) || null;
    const ownerId = owner && owner.id; if (!ownerId) throw new Error('Не найден ownerId Render');
    svc = await rd('POST', '/services', {
      type: 'web_service', name: SERVICE_NAME, ownerId, repo: repo.html_url, branch: 'main', autoDeploy: 'no',
      serviceDetails: {
        plan: process.env.RENDER_PLAN || 'starter', region: 'frankfurt', runtime: 'node',
        envSpecificDetails: { buildCommand: 'npm ci --omit=dev', startCommand: 'node src/tgapp/index.js' },
      },
    });
    console.log('Render сервис создан:', svc.id, svc.serviceDetails?.url);
  } else console.log('Render сервис уже есть:', svc.id);

  // 4. Disk /data
  try {
    const disks = await rd('GET', `/disks?ownerId=${svc.ownerId || ''}`);
    const arr = Array.isArray(disks) ? disks.map(d => d.disk || d) : [];
    if (!arr.find(d => d.serviceId === svc.id)) {
      await rd('POST', '/disks', { name: 'data', sizeGB: 1, mountPath: '/data', serviceId: svc.id });
      console.log('Диск /data создан');
    } else console.log('Диск /data уже есть');
  } catch (e) { console.log('Диск: ' + e.message); }

  // 5. env vars
  const url = svc.serviceDetails?.url || svc.url || '';
  const env = [
    { key: 'NODE_VERSION', value: '20.11.1' },
    { key: 'DATA_DIR', value: '/data' },
    { key: 'BOT_TOKEN', value: process.env.TG_BOT_TOKEN },
    { key: 'BOT_USERNAME', value: BOT_USERNAME },
    { key: 'OWNER_TG_ID', value: OWNER_TG_ID },
    { key: 'WEBAPP_URL', value: url },
  ];
  if (process.env.GEMINI_API_KEY) env.push({ key: 'GEMINI_API_KEY', value: process.env.GEMINI_API_KEY });
  await rd('PUT', `/services/${svc.id}/env-vars`, env);
  console.log('Переменные окружения заданы');

  // 6. deploy
  const dep = await rd('POST', `/services/${svc.id}/deploys`, { clearCache: false });
  console.log('Деплой запущен:', dep.id);
  for (let i = 0; i < 60; i++) {
    await sleep(10000);
    const d = await rd('GET', `/services/${svc.id}/deploys/${dep.id}`);
    const status = d.status || d.deploy?.status;
    console.log('  статус:', status);
    if (status === 'live') break;
    if (status === 'build_failed' || status === 'deactivated' || status === 'canceled') throw new Error('Деплой не удался: ' + status);
  }
  console.log('ГОТОВО. URL:', url);
  console.log('Бот: https://t.me/' + (BOT_USERNAME || '').replace(/^@/, ''));
  fs.writeFileSync(path.join(ROOT, 'deploy-result.json'), JSON.stringify({ serviceId: svc.id, url, repo: repo.html_url }, null, 2));
}
main().catch(e => { console.error('ОШИБКА:', e.message); process.exit(1); });
