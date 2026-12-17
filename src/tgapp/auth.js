'use strict';
// Проверка подписи Telegram WebApp initData. Документация:
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
const crypto = require('crypto');

function parseInitData(initData) {
  const out = {};
  const raw = String(initData || '').trim().replace(/^\?/, '');
  if (!raw) return out;
  for (const part of raw.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = decodeURIComponent(i < 0 ? part : part.slice(0, i));
    const v = decodeURIComponent(i < 0 ? '' : part.slice(i + 1));
    if (k === 'user' || k === 'receiver' || k === 'chat') { try { out[k] = JSON.parse(v); } catch { out[k] = v; } } else out[k] = v;
  }
  return out;
}

function validate(initData, botToken, { maxAge = 36 * 3600 * 1000 } = {}) {
  const data = parseInitData(initData);
  if (!data.hash || !botToken) return { ok: false, error: 'нет подписи Telegram' };
  if (data.auth_date) {
    const age = Date.now() - Number(data.auth_date) * 1000;
    if (Number.isFinite(age) && age > maxAge) return { ok: false, error: 'подпись устарела, откройте приложение заново' };
  }
  const authDate = Number(data.auth_date || 0);
  const fields = [];
  for (const part of String(initData).trim().replace(/^\?/, '').split('&')) {
    if (!part || part.startsWith('hash=') || part.startsWith('signature=')) continue;
    fields.push(part);
  }
  // Telegram требует сортировку уже раскодированных пар по ключу
  const pairs = fields.map(p => { const i = p.indexOf('='); return [decodeURIComponent(p.slice(0, i)), decodeURIComponent(p.slice(i + 1))]; })
    .filter(([k]) => k !== 'hash')
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map(([k, v]) => `${k}=${v}`);
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(pairs.join('\n')).digest('hex');
  const got = String(data.hash || '').toLowerCase();
  const ok = got.length === hash.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(hash));
  if (!ok) return { ok: false, error: 'подпись Telegram не подошла' };
  if (!data.user || !data.user.id) return { ok: false, error: 'в подписи нет пользователя' };
  return { ok: true, user: data.user, authDate, startParam: data.start_param || '' };
}

module.exports = { validate, parseInitData };
