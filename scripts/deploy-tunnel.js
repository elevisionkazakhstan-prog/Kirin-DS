'use strict';
// Деплой на Render из публичного git-URL (туннель), без GitHub write.
// env: RENDER_API_KEY, TG_BOT_TOKEN, REPO_URL
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const SERVICE_NAME = process.env.SERVICE_NAME || 'elevision-lpr';
const BOT_USERNAME = process.env.BOT_USERNAME || 'ElevisionLPRbot';
const OWNER_TG_ID = process.env.OWNER_TG_ID || '399824123';
const REPO_URL = process.env.REPO_URL;
if (!REPO_URL) { console.error('Нет REPO_URL'); process.exit(1); }

async function rd(method, p, body) {
  const res = await fetch('https://api.render.com/v1' + p, { method, headers: { Authorization: `Bearer ${process.env.RENDER_API_KEY}`, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`Render ${method} ${p}: ${res.status} ${text.slice(0, 400)}`);
  return data;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  let svc = null;
  const existing = await rd('GET', '/services?limit=100');
  for (const it of (Array.isArray(existing) ? existing : [])) { const s = it.service || it; if (s.name === SERVICE_NAME) { svc = s; break; } }
  if (!svc) {
    const owners = await rd('GET', '/owners');
    const owner = (owners[0] && (owners[0].owner || owners[0])) || null;
    svc = await rd('POST', '/services', {
      type: 'web_service', name: SERVICE_NAME, ownerId: owner.id, repo: REPO_URL, branch: 'main', autoDeploy: 'no',
      serviceDetails: { plan: process.env.RENDER_PLAN || 'starter', region: 'frankfurt', runtime: 'node',
        envSpecificDetails: { buildCommand: 'npm ci --omit=dev', startCommand: 'node src/tgapp/index.js' } },
    });
    console.log('Render сервис создан:', svc.id, svc.serviceDetails?.url);
  } else {
    console.log('Render сервис уже есть:', svc.id);
    svc = await rd('PATCH', `/services/${svc.id}`, { repo: REPO_URL, branch: 'main' }).catch(e => { console.log('PATCH repo: ' + e.message); return svc; });
  }
  const url = svc.serviceDetails?.url || svc.url || '';

  try {
    const disks = await rd('GET', `/disks?ownerId=${svc.ownerId || ''}`);
    const arr = Array.isArray(disks) ? disks.map(d => d.disk || d) : [];
    if (!arr.find(d => d.serviceId === svc.id)) {
      await rd('POST', '/disks', { name: 'data', sizeGB: 1, mountPath: '/data', serviceId: svc.id });
      console.log('Диск /data создан');
    } else console.log('Диск /data уже есть');
  } catch (e) { console.log('Диск: ' + e.message); }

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
  console.log('ENV задан');

  const dep = await rd('POST', `/services/${svc.id}/deploys`, { clearCache: false });
  console.log('Деплой запущен:', dep.id, 'сервис', svc.id, url);
  for (let i = 0; i < 40; i++) {
    await sleep(10000);
    const d = await rd('GET', `/services/${svc.id}/deploys/${dep.id}`);
    const status = d.status || d.deploy?.status;
    console.log('  статус:', status);
    if (status === 'live') break;
    if (['build_failed', 'deactivated', 'canceled', 'update_failed'].includes(status)) throw new Error('Деплой не удался: ' + status);
  }
  fs.writeFileSync(path.join(ROOT, 'deploy-result.json'), JSON.stringify({ serviceId: svc.id, url, repo: REPO_URL }, null, 2));
  console.log('URL:', url);
}
main().catch(e => { console.error('ОШИБКА:', e.message); process.exit(1); });
