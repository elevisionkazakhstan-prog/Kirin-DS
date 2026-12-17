// Передача встреч и тревог людям: Telegram (группа отдела и личный чат менеджера) + вебхук в CRM
const config = require('./config');
const { logEvent } = require('./db');

async function telegram(chatId, text) {
  if (!config.telegram.token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${config.telegram.token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
  } catch (e) { logEvent(null, 'notify_error', { channel: 'telegram', error: e.message }); }
}

async function crm(event, payload) {
  if (!config.crmWebhookUrl) return;
  try {
    await fetch(config.crmWebhookUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'elevision-wa-bot', event, ...payload }),
    });
  } catch (e) { logEvent(null, 'notify_error', { channel: 'crm', error: e.message }); }
}

async function meetingBooked({ contact, meeting, manager, whenLabel }) {
  const f = safe(contact.fields);
  const text = [
    `📅 Новая встреча: ${whenLabel}`,
    `Менеджер: ${manager ? manager.name : 'не назначен'}`,
    `Клиент: ${contact.name || '—'}, ${contact.company || '—'} (${contact.position || f.position || 'должность ?'})`,
    `WhatsApp: +${contact.phone}`,
    `Формат: ${meeting.format === 'offline' ? 'офлайн' + (meeting.place ? ', ' + meeting.place : '') : 'онлайн'}`,
    contact.summary ? `Суть: ${contact.summary}` : '',
    f.pains ? `Боли: ${f.pains}` : '',
    f.timing ? `Сроки: ${f.timing}` : '',
    f.objections ? `Возражения: ${f.objections}` : '',
  ].filter(Boolean).join('\n');
  await telegram(config.telegram.chatId, text);
  if (manager?.telegram_chat_id) await telegram(manager.telegram_chat_id, text);
  await crm('meeting_booked', { contact: { ...contact, fields: f }, meeting, manager: manager ? { id: manager.id, name: manager.name } : null });
}

async function needHuman(contact, reason) {
  await telegram(config.telegram.chatId, `🙋 Нужен человек: ${contact.name || '+' + contact.phone} (${contact.company || '—'})\nПричина: ${reason || '—'}`);
  await crm('need_human', { contact: { id: contact.id, phone: contact.phone, name: contact.name, company: contact.company }, reason });
}

async function alert(text) { await telegram(config.telegram.chatId, '⚠️ ' + text); }

function safe(v) { try { return JSON.parse(v || '{}'); } catch { return {}; } }

module.exports = { meetingBooked, needHuman, alert, telegram };
