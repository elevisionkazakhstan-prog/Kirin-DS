// WhatsApp Cloud API (официальный API Meta). Без ключей работает в режиме песочницы: ничего не отправляет наружу.
const crypto = require('crypto');
const config = require('./config');

// Два официальных пути к одному и тому же WhatsApp Cloud API: напрямую через Meta или через партнёра 360dialog.
// Тело запроса одинаковое, отличаются только адрес и заголовок авторизации.
const url = () => config.is360() ? `${config.wa.d360Base}/messages` : `${config.wa.apiBase}/${config.wa.apiVersion}/${config.wa.phoneNumberId}/messages`;
const authHeaders = () => config.is360() ? { 'D360-API-KEY': config.wa.d360Key } : { Authorization: `Bearer ${config.wa.token}` };

async function call(body) {
  if (config.sandbox()) return { sandbox: true, id: 'sandbox.' + crypto.randomUUID() };
  let res;
  try {
    res = await fetch(url(), {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
    });
  } catch (e) { const err = new Error('Нет связи с WhatsApp: ' + e.message); err.code = 'network'; throw err; }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = json.error || {};
    const err = new Error(e.message || `WhatsApp API ${res.status}`);
    err.code = e.code; err.details = e.error_data?.details;
    throw err;
  }
  return { id: json.messages?.[0]?.id };
}

function sendText(to, text, opts) {
  if (!config.sandbox() && config.isGreen()) return require('./greenapi').sendText(to, text, opts);
  if (!config.sandbox() && config.isWazzup()) return require('./wazzup').sendText(to, text);
  return call({ to, type: 'text', text: { body: text, preview_url: false } });
}

// tpl: {name, lang, params:[...]} values — уже подставленные значения параметров
function sendTemplate(to, tpl, values) {
  if (!config.sandbox() && config.isWazzup()) return require('./wazzup').sendTemplate(to, tpl, values);
  const components = values.length
    ? [{ type: 'body', parameters: values.map(v => ({ type: 'text', text: String(v || '').slice(0, 60) || '-' })) }]
    : [];
  return call({ to, type: 'template', template: { name: tpl.name, language: { code: tpl.lang || 'ru' }, components } });
}

// Отметить прочитанным и показать «печатает…» (до 25 секунд или до нашего ответа)
async function markReadTyping(waMessageId) {
  if (!waMessageId || config.sandbox() || config.isWazzup() || config.isGreen()) return; // у этих провайдеров нет индикатора набора
  try { await call({ status: 'read', message_id: waMessageId, typing_indicator: { type: 'text' } }); } catch { /* не критично */ }
}

function verifySignature(rawBody, header, authHeader) {
  if (config.is360()) { // 360dialog не подписывает тело: проверяем секретный заголовок, который сами задали при настройке вебхука
    const a = Buffer.from('Bearer ' + config.wa.webhookSecret), b = Buffer.from(String(authHeader || ''));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (!config.wa.appSecret) return true; // без секрета проверку пропускаем (только для теста)
  if (!header) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', config.wa.appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Разбор входящего вебхука в простой список событий
function parseWebhook(body) {
  const out = { messages: [], statuses: [], echoes: [] };
  for (const entry of body.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name]));
    for (const m of v.messages || []) {
      let text = '';
      if (m.type === 'text') text = m.text?.body || '';
      else if (m.type === 'button') text = m.button?.text || '';
      else if (m.type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
      else if (m.type === 'audio') text = '[клиент прислал голосовое сообщение]';
      else if (m.type === 'image') text = '[клиент прислал фото]' + (m.image?.caption ? ' ' + m.image.caption : '');
      else if (m.type === 'document') text = '[клиент прислал документ]' + (m.document?.caption ? ' ' + m.document.caption : '');
      else if (m.type === 'sticker') text = '[стикер]';
      else if (m.type === 'reaction') continue;
      else text = `[сообщение типа ${m.type}]`;
      out.messages.push({ from: m.from, id: m.id, text, profileName: names[m.from] });
    }
    // Режим совместной работы с приложением WhatsApp Business: сообщения, которые менеджер отправил с телефона
    for (const m of v.message_echoes || []) {
      const text = m.type === 'text' ? (m.text?.body || '') : `[менеджер отправил с телефона: ${m.type}]`;
      if (m.to) out.echoes.push({ to: m.to, id: m.id, text });
    }
    for (const s of v.statuses || []) {
      const er = s.errors?.[0];
      out.statuses.push({ id: s.id, status: s.status, code: er?.code, error: er ? (er.error_data?.details || er.title || er.message) : undefined });
    }
  }
  return out;
}

function sendFile(to, filePath, caption) {
  if (config.sandbox()) return Promise.resolve({ id: 'demo-file-' + Date.now() });
  if (config.isGreen()) return require('./greenapi').sendFile(to, filePath, caption);
  return Promise.reject(new Error('Отправка файлов работает только через GREEN-API'));
}

module.exports = { sendFile, sendText, sendTemplate, markReadTyping, verifySignature, parseWebhook, authHeaders };
