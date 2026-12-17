// Wazzup API v3 (https://wazzup24.com/help/api-en/). Контракт:
//   отправка   POST /v3/message  {channelId, chatType:'whatsapp', chatId:'7701…', text | templateId+templateValues} → 201 {messageId}
//   ошибки     {status, error:'ИМЯ', description}
//   вебхук     POST {messages:[{messageId, channelId, chatType, chatId, type, status:'inbound'|…, isEcho, text, contact}], statuses:[{messageId, status, error}]}
//              при подписке Wazzup шлёт {test:true} и ждёт 200
//   каналы     GET /v3/channels → [{channelId, transport:'wapi'|'whatsapp'|…, plainId, state}]   (wapi = WhatsApp Business API)
//   шаблоны    GET /v3/templates/whatsapp → [{templateGuid, name, status, language}]
const config = require('./config');

// Имена ошибок Wazzup → коды, которые понимает engine.handleSendError
const ERR = {
  BAD_CONTACT: 131026,
  '24_HOURS_EXCEEDED': 131047,
  TEMPLATE_REJECTED: 132015,
  MESSAGES_IS_SPAM: 131048, SPAM: 131048, TOO_MANY_EXT_REQS: 131048,
  BALANCE_IS_EMPTY: 131042, CHANNEL_NO_MONEY: 131042,
  CHANNEL_BLOCKED: 131031, CHANNEL_WAPI_REJECTED: 131031, CHANNEL_REJECTED: 131031, CHANNEL_NOT_FOUND: 131031, MESSAGES_NOT_TEXT_FIRST: 131031,
  MESSAGE_CHANNEL_UNAVAILABLE: 130429, CHANNEL_LIMIT_EXCEEDED: 130429,
};
const fail = (code, message) => { const e = new Error(message); e.code = code; return e; };

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(config.wa.wazzupBase + path, {
      method, signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${config.wa.wazzupKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) { throw fail('network', 'Нет связи с Wazzup: ' + e.message); }
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = {}; }
  if (res.ok) return json;
  if (res.status === 401 || res.status === 403) throw fail(190, 'Wazzup не принял API-ключ');
  throw fail(ERR[json.error] || json.error || res.status, `${json.error || 'Ошибка ' + res.status}: ${json.description || ''}`.trim());
}

// Канал: WABA (transport wapi). Берём WAZZUP_CHANNEL_ID или единственный активный wapi-канал аккаунта.
let chan = null, chanAt = 0;
async function channel() {
  if (chan && Date.now() - chanAt < 10 * 60e3) return chan;
  const list = await api('GET', '/v3/channels');
  const all = Array.isArray(list) ? list : (list.channels || []);
  const found = config.wa.wazzupChannelId ? all.find(c => c.channelId === config.wa.wazzupChannelId) : all.find(c => c.transport === 'wapi' && c.state === 'active') || all.find(c => c.transport === 'wapi');
  if (!found) throw fail(131031, config.wa.wazzupChannelId ? 'Канал WAZZUP_CHANNEL_ID не найден в аккаунте Wazzup' : 'В аккаунте Wazzup нет канала WhatsApp Business API (WABA)');
  chan = found; chanAt = Date.now();
  return chan;
}

let tpls = null, tplsAt = 0;
async function templates(force) {
  if (!force && tpls && Date.now() - tplsAt < 5 * 60e3) return tpls;
  const list = await api('GET', '/v3/templates/whatsapp');
  tpls = Array.isArray(list) ? list : (list.templates || list.data || []); tplsAt = Date.now();
  return tpls;
}

async function sendText(to, text) {
  const ch = await channel();
  const r = await api('POST', '/v3/message', { channelId: ch.channelId, chatType: 'whatsapp', chatId: to, text });
  return { id: r.messageId };
}

async function sendTemplate(to, tpl, values) {
  const ch = await channel();
  // писать первым можно только одобренным шаблоном через канал WhatsApp Business API
  if (ch.transport !== 'wapi') throw fail(132001, 'Писать первым можно только через канал WhatsApp Business API (WABA) в Wazzup');
  let t = (await templates()).find(x => x.name === tpl.name);
  if (!t || String(t.status).toUpperCase() !== 'APPROVED') t = (await templates(true)).find(x => x.name === tpl.name);
  if (!t) throw fail(132001, `Шаблон ${tpl.name} не создан в Wazzup`);
  if (String(t.status).toUpperCase() !== 'APPROVED') throw fail(132001, `Шаблон ${tpl.name} ещё не одобрен (статус ${t.status})`);
  const r = await api('POST', '/v3/message', { channelId: ch.channelId, chatType: 'whatsapp', chatId: to, templateId: t.templateGuid, templateValues: values.map(String) });
  return { id: r.messageId };
}

const PLACEHOLDER = { image: '[клиент прислал фото]', audio: '[клиент прислал голосовое сообщение]', video: '[клиент прислал видео]', document: '[клиент прислал документ]', vcard: '[клиент прислал контакт]', geo: '[клиент прислал геолокацию]', missing_call: '[пропущенный звонок в WhatsApp]' };
function parseWebhook(body) {
  const out = { messages: [], statuses: [], echoes: [], test: !!body.test };
  const own = config.wa.wazzupChannelId || chan?.channelId;
  for (const m of body.messages || []) {
    if (m.chatType !== 'whatsapp' || !m.chatId) continue;         // группы и другие мессенджеры не трогаем
    if (own && m.channelId && m.channelId !== own) continue;      // чужой канал аккаунта
    if (m.isDeleted || m.isEdited) continue;
    const text = [PLACEHOLDER[m.type], m.text].filter(Boolean).join(' ') || `[сообщение типа ${m.type}]`;
    if (m.isEcho || (m.status && m.status !== 'inbound')) {
      if (m.status === 'error') out.statuses.push({ id: m.messageId, status: 'failed', code: ERR[m.error?.error] || m.error?.error, error: m.error?.description });
      else out.echoes.push({ to: m.chatId, id: m.messageId, text });
    } else {
      const name = m.contact?.name && !/^\+?\d[\d\s()-]+$/.test(m.contact.name) ? m.contact.name : undefined; // Wazzup подставляет номер вместо имени
      out.messages.push({ from: m.chatId, id: m.messageId, text, profileName: name });
    }
  }
  for (const s of body.statuses || []) {
    if (!['sent', 'delivered', 'read', 'error'].includes(s.status)) continue;
    out.statuses.push({ id: s.messageId, status: s.status === 'error' ? 'failed' : s.status, code: ERR[s.error?.error] || s.error?.error, error: s.error?.description });
  }
  return out;
}

const webhookUrl = () => `${config.wa.publicUrl}/webhook/wazzup/${config.wa.webhookSecret}`;
async function setWebhook() {
  await api('PATCH', '/v3/webhooks', { webhooksUri: webhookUrl(), subscriptions: { messagesAndStatuses: true, contactsAndDealsCreation: false, channelsUpdates: false, templateStatus: false } });
  return api('GET', '/v3/webhooks');
}

module.exports = { api, channel, templates, sendText, sendTemplate, parseWebhook, setWebhook, webhookUrl };
