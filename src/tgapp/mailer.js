'use strict';
// Рассылка в WhatsApp через GREEN-API прямо из приложения: берёт контакты с телефонами из результата поиска.
const creds = require('./creds');
const store = require('./store');

function green() {
  const id = creds.get('green_id'); const token = creds.get('green_token');
  const host = /^\d{4}/.test(id) ? `https://${id.slice(0, 4)}.api.green-api.com` : 'https://api.green-api.com';
  return { id, token, host, ready: !!(id && token) };
}

function digits(phone) {
  let n = String(phone || '').replace(/\D/g, '');
  if (n.length === 11 && n.startsWith('8')) n = '7' + n.slice(1);
  if (n.length === 10) n = '7' + n;
  return n;
}

function render(template, c) {
  return String(template || '')
    .replace(/\{name\}/gi, (c.name || '').split(' ')[0] || 'добрый день')
    .replace(/\{full_name\}/gi, c.name || '')
    .replace(/\{company\}/gi, c.company || '')
    .replace(/\{position\}/gi, c.position || '');
}

async function sendOne(phone, text, timeout = 25000) {
  const g = green();
  if (!g.ready) throw new Error('GREEN-API не настроен: укажите idInstance и ApiTokenInstance в Настройках');
  const res = await fetch(`${g.host}/waInstance${g.id}/sendMessage/${g.token}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId: `${digits(phone)}@c.us`, message: text, linkPreview: false }),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.idMessage) {
    if (res.status === 401 || res.status === 403) throw new Error('GREEN-API не принял idInstance или ApiTokenInstance');
    if (res.status === 466) throw new Error('GREEN-API: исчерпан лимит тарифа' + (data?.invokeStatus?.description ? ': ' + data.invokeStatus.description : ''));
    throw new Error(`GREEN-API ${res.status}: ${data?.message || 'не отправилось'}`);
  }
  return data.idMessage;
}

async function run({ userId, searchId, text, ids, dryRun = false }) {
  const search = store.getSearch(searchId);
  if (!search || !search.result) throw new Error('Нет результата поиска для рассылки');
  if (search.user_id !== userId) throw new Error('Этот поиск принадлежит другому пользователю');
  const all = search.result.contacts || [];
  const pick = Array.isArray(ids) && ids.length ? all.filter((_, i) => ids.includes(i)) : all;
  const targets = pick.filter(c => c.phone && digits(c.phone).length >= 11);
  if (!targets.length) throw new Error('В выбранных контактах нет телефонов');
  if (!String(text || '').trim()) throw new Error('Введите текст сообщения');
  if (dryRun) {
    const g = green();
    return { total: targets.length, sent: 0, failed: 0, dryRun: true, ready: g.ready, preview: targets.slice(0, 5).map(c => ({ name: c.name || c.company || '', phone: c.phone, text: render(text, c) })) };
  }
  const log = []; let sent = 0, failed = 0;
  for (const c of targets) {
    const msg = render(text, c);
    try { const id = await sendOne(c.phone, msg); sent++; log.push({ ok: true, name: c.name || '', phone: c.phone, id }); }
    catch (e) { failed++; log.push({ ok: false, name: c.name || '', phone: c.phone, error: e.message }); }
    await new Promise(r => setTimeout(r, 1200));
  }
  const mailingId = store.saveMailing({ user_id: userId, search_id: searchId, text, total: targets.length, sent, failed, log });
  return { mailingId, total: targets.length, sent, failed, log };
}

module.exports = { green, digits, render, run, sendOne };
