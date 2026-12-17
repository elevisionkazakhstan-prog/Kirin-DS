// GREEN-API (https://green-api.com/docs/api/). Контракт:
//   отправка     POST {apiUrl}/waInstance{id}/sendMessage/{token}  {chatId:'7701…@c.us', message} → {idMessage}
//   получение    GET  …/receiveNotification/{token}?receiveTimeout=5..60 → null | {receiptId, body}
//                DELETE …/deleteNotification/{token}/{receiptId}   (иначе то же уведомление придёт снова)
//   уведомления  incomingMessageReceived {idMessage, senderData:{chatId, senderName}, messageData:{typeMessage, textMessageData|extendedTextMessageData}}
//                outgoingMessageReceived — менеджер написал с телефона;  outgoingMessageStatus {idMessage, status}
//                stateInstanceChanged {stateInstance}
//   состояние    GET …/getStateInstance/{token} → {stateInstance:'authorized'|'notAuthorized'|'blocked'|'yellowCard'|'starting'}
// Публичный адрес не нужен: бот сам забирает уведомления, поэтому работает с обычного компьютера.
const config = require('./config');
function creds() {
  try { const c = require('./tgapp/creds'); const id = c.get('green_id'); const token = c.get('green_token'); if (id && token) return { id, token }; } catch { /* нет приложения */ }
  return { id: config.wa.greenId, token: config.wa.greenToken };
}
function host(id) {
  const own = /^\d{4}/.test(id || '') ? `https://${id.slice(0, 4)}.api.green-api.com` : 'https://api.green-api.com';
  const def = /^\d{4}/.test(config.wa.greenId || '') ? `https://${String(config.wa.greenId).slice(0, 4)}.api.green-api.com` : 'https://api.green-api.com';
  if (config.wa.greenUrl && config.wa.greenUrl !== def) return config.wa.greenUrl; // свой адрес (тестовый стенд)
  return own;
}
const url = method => { const c = creds(); return `${host(c.id)}/waInstance${c.id}/${method}/${c.token}`; };
const configured = () => { const c = creds(); return !!(c.id && c.token); };
const fail = (code, message) => { const e = new Error(message); e.code = code; return e; };

async function api(httpMethod, method, body, { suffix = '', timeout = 20000 } = {}) {
  let res;
  try {
    res = await fetch(url(method) + suffix, { method: httpMethod, signal: AbortSignal.timeout(timeout), headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw fail('network', 'Нет связи с GREEN-API: ' + e.message); }
  const text = await res.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* пустой ответ */ }
  if (res.ok) return json;
  if (res.status === 401 || res.status === 403) throw fail(190, 'GREEN-API не принял idInstance или apiTokenInstance');
  if (res.status === 466) throw fail(131042, 'GREEN-API: исчерпан лимит тарифа' + (json?.invokeStatus?.description ? ': ' + json.invokeStatus.description : ''));
  if (res.status === 429) throw fail(130429, 'GREEN-API: слишком много запросов');
  throw fail(res.status, `GREEN-API ${res.status}: ${json?.message || text.slice(0, 200)}`);
}

const chatIdFor = phone => {
  try { const row = require('./db').db.prepare('SELECT wa_chat FROM contacts WHERE phone = ?').get(phone); if (row?.wa_chat) return row.wa_chat; } catch { /* нет базы */ }
  return `${phone}@c.us`;
};
// typingTime: клиент 1–2,5 секунды видит «печатает…», потом приходит сообщение (допустимо 1000–20000 мс)
const typingFor = text => Math.max(1000, Math.min(2500, String(text).length * 25));
async function sendText(to, text, opts = {}) {
  if (opts.buttons?.length && process.env.GREEN_BUTTONS !== 'off') {
    // кнопки-ответы (бета у GREEN-API): до 3 кнопок, текст кнопки до 25 символов. Не получилось — шлём обычным текстом
    try {
      const b = await api('POST', 'sendInteractiveButtonsReply', { chatId: chatIdFor(to), body: text,
        buttons: opts.buttons.slice(0, 3).map((t, i) => ({ buttonId: String(i + 1), buttonText: String(t).slice(0, 25) })) });
      if (b?.idMessage) return { id: b.idMessage };
    } catch { /* ниже обычный текст */ }
  }
  const r = await api('POST', 'sendMessage', { chatId: chatIdFor(to), message: text, linkPreview: false, typingTime: typingFor(text) });
  if (!r?.idMessage) throw fail('bad_response', 'GREEN-API не вернул id сообщения');
  return { id: r.idMessage };
}

// Файл с диска: POST {apiUrl}/waInstance{id}/sendFileByUpload/{token}, form-data chatId, file, fileName, caption → {idMessage, urlFile}
async function sendFile(to, filePath, caption) {
  const fs = require('fs'), path = require('path');
  const form = new FormData();
  form.append('chatId', chatIdFor(to));
  form.append('file', new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  form.append('fileName', path.basename(filePath));
  if (caption) form.append('caption', String(caption).slice(0, 1024));
  let res;
  try { res = await fetch(url('sendFileByUpload'), { method: 'POST', signal: AbortSignal.timeout(120000), body: form }); }
  catch (e) { throw fail('network', 'Нет связи с GREEN-API: ' + e.message); }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.idMessage) throw fail(res.status, `GREEN-API не принял файл (${res.status}): ${json?.message || ''}`);
  return { id: json.idMessage };
}

// Есть ли у номера WhatsApp: POST checkWhatsapp {phoneNumber} → {existsWhatsapp}
async function hasWhatsapp(phone) {
  const r = await api('POST', 'checkWhatsapp', { phoneNumber: Number(String(phone).replace(/\D/g, '')) });
  return r?.existsWhatsapp !== false;
}

const getState = async () => (await api('GET', 'getStateInstance'))?.stateInstance || 'unknown';
const receive = seconds => api('GET', 'receiveNotification', null, { suffix: `?receiveTimeout=${seconds}`, timeout: (seconds + 15) * 1000 });
const remove = receiptId => api('DELETE', 'deleteNotification', null, { suffix: `/${receiptId}` });

// Нужные настройки инстанса. Меняем только при отличии: после SetSettings инстанс перезапускается.
const WANT = { webhookUrl: '', incomingWebhook: 'yes', outgoingWebhook: 'yes', outgoingMessageWebhook: 'yes', outgoingAPIMessageWebhook: 'no', stateWebhook: 'yes', markIncomingMessagesReadedOnReply: 'yes' };
async function ensureSettings() {
  const cur = await api('GET', 'getSettings') || {};
  const diff = Object.entries(WANT).filter(([k, v]) => (cur[k] ?? '') !== v);
  if (!diff.length) return false;
  await api('POST', 'setSettings', WANT);
  return true;
}

const PLACEHOLDER = { imageMessage: '[клиент прислал фото]', videoMessage: '[клиент прислал видео]', audioMessage: '[клиент прислал голосовое сообщение]', documentMessage: '[клиент прислал документ]', locationMessage: '[клиент прислал геолокацию]', contactMessage: '[клиент прислал контакт]', stickerMessage: '[стикер]', pollMessage: '[опрос]' };
function textOf(md = {}) {
  const t = md.typeMessage;
  if (t === 'textMessage') return md.textMessageData?.textMessage || '';
  if (t === 'extendedTextMessage' || t === 'quotedMessage') return md.extendedTextMessageData?.text || md.textMessageData?.textMessage || '';
  if (t === 'interactiveButtonsResponse' || t === 'interactiveButtonsReply') return md.interactiveButtonsResponse?.selectedDisplayText || md.interactiveButtonsReply?.selectedDisplayText || '';
  if (t === 'buttonsResponseMessage') return md.buttonsResponseMessage?.selectedButtonText || '';
  if (t === 'templateButtonsReplyMessage') return md.templateButtonReplyMessage?.selectedDisplayText || '';
  if (t === 'reactionMessage' || t === 'editedMessage' || t === 'deletedMessage') return null;
  const cap = md.fileMessageData?.caption;
  return [PLACEHOLDER[t] || `[сообщение типа ${t}]`, cap].filter(Boolean).join(' ');
}

// Уведомление GREEN-API → общий формат движка
function parse(body) {
  const out = { messages: [], statuses: [], echoes: [], state: null };
  if (!body) return out;
  const chat = body.senderData?.chatId || body.chatId || '';
  const personal = /@(c\.us|lid)$/.test(chat);
  if (body.typeWebhook === 'incomingMessageReceived' && personal) {
    const text = textOf(body.messageData);
    if (text !== null) out.messages.push({ from: chat.replace(/@.*/, ''), chat, id: body.idMessage, text, profileName: body.senderData.senderName || body.senderData.senderContactName || undefined });
  } else if (body.typeWebhook === 'outgoingMessageReceived' && personal) {
    const text = textOf(body.messageData);
    if (text !== null) out.echoes.push({ to: chat.replace(/@.*/, ''), id: body.idMessage, text });
  } else if (body.typeWebhook === 'outgoingMessageStatus') {
    const s = body.status;
    if (['sent', 'delivered', 'read'].includes(s)) out.statuses.push({ id: body.idMessage, status: s });
    else if (s === 'noAccount') out.statuses.push({ id: body.idMessage, status: 'failed', code: 131026, error: 'У номера нет WhatsApp' });
    else if (s === 'yellowCard') out.statuses.push({ id: body.idMessage, status: 'failed', code: 131048, error: 'WhatsApp приостановил отправку с номера из-за жалоб на спам' });
    else if (s === 'failed') out.statuses.push({ id: body.idMessage, status: 'failed', error: body.description || 'Сообщение не отправлено' });
  } else if (body.typeWebhook === 'stateInstanceChanged') out.state = body.stateInstance;
  return out;
}

module.exports = { configured,  api, hasWhatsapp, sendText, sendFile, getState, receive, remove, ensureSettings, parse };
