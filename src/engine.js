// Логика бота: входящие, ответы, касания, встречи
const config = require('./config');
const { db, getSetting, logEvent, touchContact, emitChange } = require('./db');
const scenarios = require('./scenarios');
const defaults = require('./knowledge');
const wa = require('./whatsapp');
const brain = require('./brain');
const notify = require('./notify');
const { freeSlots, pickManager } = require('./slots');
const { normalizePhone, inWindow, nextInWindow, rand, iso, humanDate, shortWhen } = require('./util');
const { safeJson } = require('./prompt');

const STOP_RE = /^\s*(стоп|stop|отписаться|отпишите( меня)?|не пишите( мне)?( больше)?|больше не пишите|удалите (мой )?номер)\s*[.!]*\s*$/i;
const DAY = 864e5, HOUR = 3600e3;

const getContact = id => db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
const byPhone = phone => db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
const templateByKey = key => getSetting('templates').find(t => t.key === key);
// у GREEN-API нет правила 24 часов; у официального API оно есть
const windowOpen = c => (config.isGreen() && !config.sandbox()) || !!c.last_inbound_at && Date.now() - new Date(c.last_inbound_at).getTime() < 23.5 * HOUR;
const plannedMeeting = contactId => db.prepare(`SELECT * FROM meetings WHERE contact_id = ? AND status = 'planned' AND starts_at > ? ORDER BY starts_at LIMIT 1`).get(contactId, iso(new Date()));

function renderTemplate(tpl, contact, extra = {}) {
  // параметр шаблона WhatsApp не может быть пустым, поэтому без имени обращаемся нейтрально
  const firstName = (contact.name || '').trim().split(/\s+/)[0] || 'коллеги';
  const map = { name: firstName, company: contact.company || 'вашей компании', ...extra };
  const values = tpl.params.map(p => String(map[p] ?? '').replace(/\s+/g, ' ').trim() || '-');
  const text = tpl.text.replace(/\{\{(\d+)\}\}/g, (_, i) => values[i - 1] ?? '');
  return { values, text };
}

function insertMessage(m) {
  setImmediate(() => emitChange({ contact_id: m.contact_id, type: 'message' }));
  return db.prepare(`INSERT INTO messages(contact_id, direction, author, text, template, wa_id, status, error)
    VALUES(@contact_id, @direction, @author, @text, @template, @wa_id, @status, @error)`).run({
    template: null, wa_id: null, status: null, error: null, ...m,
  }).lastInsertRowid;
}

// ---------- отправка ----------
async function sendTemplateNow(contact, key, extra, opts = {}) {
  const tpl = templateByKey(key);
  if (!tpl) { logEvent(contact.id, 'send_error', { message: `Шаблон ${key} не найден в настройках` }); return false; }
  const { values, text } = renderTemplate(tpl, contact, extra);
  if (config.isGreen() && !config.sandbox()) {
    // Через GREEN-API первое сообщение уходит только из запущенной кампании или кнопкой «Написать первым».
    if (!contact.last_inbound_at && !opts.consented && !opts.campaign) {
      insertMessage({ contact_id: contact.id, direction: 'out', author: 'bot', text, status: 'failed', error: 'Через GREEN-API бот не пишет первым тем, кто не писал нам сам' });
      logEvent(contact.id, 'send_error', { code: 'no_inbound', message: 'первое сообщение по базе через GREEN-API отключено' });
      return false;
    }
    return sendTextNow(contact, text);
  }
  try {
    const r = await wa.sendTemplate(contact.phone, tpl, values);
    insertMessage({ contact_id: contact.id, direction: 'out', author: 'bot', text, template: tpl.name, wa_id: r.id, status: 'sent' });
    touchContact(contact.id, { last_outbound_at: iso(new Date()) });
    return true;
  } catch (e) {
    insertMessage({ contact_id: contact.id, direction: 'out', author: 'bot', text, template: tpl.name, status: 'failed', error: e.message });
    await handleSendError(contact, e.code, e.message, tpl.name);
    return false;
  }
}

async function sendTextNow(contact, text, author = 'bot', opts) {
  if (!windowOpen(contact)) {
    insertMessage({ contact_id: contact.id, direction: 'out', author, text, status: 'failed', error: 'Клиент не писал больше 24 часов: WhatsApp разрешает писать только шаблоном' });
    return false;
  }
  try {
    const r = await wa.sendText(contact.phone, text, opts);
    insertMessage({ contact_id: contact.id, direction: 'out', author, text: text + (opts?.buttons?.length ? '\n[кнопки: ' + opts.buttons.join(' | ') + ']' : ''), wa_id: r.id, status: 'sent' });
    touchContact(contact.id, { last_outbound_at: iso(new Date()) });
    return true;
  } catch (e) {
    insertMessage({ contact_id: contact.id, direction: 'out', author, text, status: 'failed', error: e.message });
    await handleSendError(contact, e.code, e.message);
    return false;
  }
}

// Холодное сообщение текстом из сценария (GREEN-API или песочница)
async function sendColdText(contact, raw, opts = {}) {
  const text = scenarios.render(raw, contact);
  if (config.isGreen() && !config.sandbox()) {
    if (!contact.last_inbound_at && !opts.consented && !opts.campaign) {
      insertMessage({ contact_id: contact.id, direction: 'out', author: 'bot', text, status: 'failed', error: 'Через GREEN-API бот не пишет первым тем, кто не писал нам сам' });
      return false;
    }
    return sendTextNow(contact, text);
  }
  try {
    const r = await wa.sendText(contact.phone, text);
    insertMessage({ contact_id: contact.id, direction: 'out', author: 'bot', text, wa_id: r.id, status: 'sent' });
    touchContact(contact.id, { last_outbound_at: iso(new Date()) });
    return true;
  } catch (e) {
    insertMessage({ contact_id: contact.id, direction: 'out', author: 'bot', text, status: 'failed', error: e.message });
    await handleSendError(contact, e.code, e.message);
    return false;
  }
}

// ---------- медиа: фото и видео из папки media/ ----------
const path = require('path');
const { mediaAllowed, mediaPath, mediaSent } = require('./media');
async function sendMediaNow(contact, file, caption, author = 'bot') {
  const label = `[файл: ${file}]` + (caption ? ' ' + caption : '');
  if (!mediaAllowed(file, contact.scenario)) { logEvent(contact.id, 'send_error', { message: `Файла ${file} нет среди материалов` }); return false; }
  try {
    const r = await wa.sendFile(contact.phone, mediaPath(file), caption);
    insertMessage({ contact_id: contact.id, direction: 'out', author, text: label, wa_id: r.id, status: 'sent' });
    touchContact(contact.id, { last_outbound_at: iso(new Date()) });
    logEvent(contact.id, 'media_sent', { file });
    return true;
  } catch (e) {
    insertMessage({ contact_id: contact.id, direction: 'out', author, text: label, status: 'failed', error: e.message });
    return false;
  }
}

// Ошибки WhatsApp, после которых продолжать рассылку нельзя: останавливаем все кампании и зовём человека.
const PAUSE_CODES = {
  131048: 'WhatsApp ограничил номер из-за жалоб на спам',
  130429: 'превышен лимит скорости отправки',
  80007: 'превышен лимит аккаунта WhatsApp',
  368: 'аккаунт временно заблокирован за нарушение правил',
  131031: 'аккаунт WhatsApp заблокирован',
  131042: 'проблема с оплатой в WhatsApp Manager',
  190: 'токен WhatsApp недействителен или истёк',
  132001: 'шаблон не найден или ещё не одобрен Meta',
  132000: 'число переменных в шаблоне не совпадает с шаблоном в Meta',
  132015: 'шаблон поставлен Meta на паузу за низкое качество',
  132016: 'шаблон отключён Meta',
};
let lastAlert = 0;
async function handleSendError(contact, code, message, templateName, asyncFail) {
  code = Number(code) || code;
  logEvent(contact.id, 'send_error', { code, message, template: templateName });
  if (code === 131026) { // номер не в WhatsApp или недоступен
    touchContact(contact.id, { stage: 'lost', lost_reason: 'нет WhatsApp или номер недоступен', next_touch_at: null });
    return;
  }
  if (code === 131049 || code === 131056) { // лимит рекламы для этого человека: попробуем позже, номеру ничего не грозит
    if (['new', 'contacted'].includes(contact.stage)) touchContact(contact.id, { next_touch_at: iso(new Date(Date.now() + 2 * DAY)), ...(asyncFail && contact.touch_step < 99 ? { touch_step: Math.max(0, (contact.touch_step || 1) - 1) } : {}) });
    return;
  }
  if (PAUSE_CODES[code]) {
    const paused = db.prepare(`UPDATE campaigns SET status = 'paused' WHERE status = 'running'`).run().changes;
    logEvent(null, 'campaigns_auto_paused', { code, message, reason: PAUSE_CODES[code], template: templateName });
    if (paused || Date.now() - lastAlert > HOUR) {
      lastAlert = Date.now();
      await notify.alert(`Рассылки остановлены: ${PAUSE_CODES[code]} (код ${code})${templateName ? ', шаблон ' + templateName : ''}. ${message}`);
    }
  }
}

// ---------- входящие ----------
async function recordInbound({ from, id, text, profileName, chat }) {
  const phone = normalizePhone(from);
  if (!phone) return null;
  let c = byPhone(phone);
  if (!c) {
    const r = db.prepare(`INSERT INTO contacts(phone, name, stage, scenario, note) VALUES(?,?,?,?,?)`)
      .run(phone, profileName || null, 'replied', 'sales', 'Написал сам (входящий)');
    c = getContact(r.lastInsertRowid);
    logEvent(c.id, 'inbound_new', {});
  }
  if (id && db.prepare('SELECT 1 FROM messages WHERE wa_id = ?').get(id)) return c; // дубль вебхука
  insertMessage({ contact_id: c.id, direction: 'in', author: 'client', text, wa_id: id });

  const patch = { last_inbound_at: iso(new Date()), next_touch_at: null, nudges: 0, send_fails: 0 };
  if (chat && chat !== c.wa_chat) patch.wa_chat = chat;
  if (!c.name && profileName) patch.name = profileName;
  if (['new', 'contacted', 'silent', 'nurture', 'lost'].includes(c.stage)) patch.stage = 'replied';

  if (STOP_RE.test(text)) {
    Object.assign(patch, { opted_out: 1, stage: 'optout', reply_due_at: null });
    touchContact(c.id, patch);
    db.prepare(`UPDATE messages SET answered = 1 WHERE contact_id = ? AND direction = 'in'`).run(c.id);
    db.prepare(`UPDATE outbox SET sent = 1 WHERE contact_id = ? AND sent = 0`).run(c.id);
    cancelMeetings(c.id, 'клиент попросил не писать');
    logEvent(c.id, 'opt_out', { text });
    const fresh = getContact(c.id);
    await sendTextNow(fresh, 'Понял, больше не пишем. Извините за беспокойство');
    return fresh;
  }
  if (c.opted_out) { patch.opted_out = 0; if (c.stage === 'optout') patch.stage = 'replied'; } // сам написал снова — разговор разрешён

  // Ответим с человеческой паузой; если клиент пишет несколькими сообщениями — дождёмся последнего
  const sch = getSetting('schedule');
  let delay = rand(sch.reply_delay_min, sch.reply_delay_max) * 1000;
  if (config.sandbox()) delay = Math.min(delay, 2500);
  let due = new Date(Date.now() + delay);
  if (!config.sandbox() && !inWindow(due, sch.reply_from, sch.reply_to)) due = nextInWindow(due, sch.reply_from, sch.reply_to);
  patch.reply_due_at = iso(due);
  touchContact(c.id, patch);
  logEvent(c.id, 'inbound', {});
  return getContact(c.id);
}

// Статусы доставки приходят отдельно; ошибки доставки шаблонов — тоже здесь, а не в ответе на отправку
async function recordStatus({ id, status, code, error }) {
  if (!id) return;
  const m = db.prepare('SELECT * FROM messages WHERE wa_id = ?').get(id);
  if (!m) return;
  const rank = { sent: 1, delivered: 2, read: 3, failed: 4 };
  if ((rank[status] || 0) < (rank[m.status] || 0)) return; // статусы могут прийти не по порядку
  db.prepare('UPDATE messages SET status = ?, error = COALESCE(?, error) WHERE id = ?').run(status, error || null, m.id);
  if (status === 'failed' && m.status !== 'failed') {
    const c = getContact(m.contact_id);
    if (c) await handleSendError(c, code, error || 'Сообщение не доставлено', m.template, true);
  }
}

// Менеджер ответил клиенту с телефона (приложение WhatsApp Business): записываем и ставим бота на паузу в этом диалоге
function recordEcho({ to, id, text }) {
  const phone = normalizePhone(to); if (!phone) return;
  if (id && db.prepare('SELECT 1 FROM messages WHERE wa_id = ?').get(id)) return; // это наше же сообщение
  let c = byPhone(phone);
  if (!c) c = getContact(db.prepare(`INSERT INTO contacts(phone, stage, note) VALUES(?, 'replied', 'Диалог начат менеджером с телефона')`).run(phone).lastInsertRowid);
  insertMessage({ contact_id: c.id, direction: 'out', author: 'human', text, wa_id: id, status: 'sent' });
  db.prepare(`UPDATE outbox SET sent = 1 WHERE contact_id = ? AND sent = 0 AND author = 'bot'`).run(c.id);
  touchContact(c.id, { bot_paused: 1, reply_due_at: null, next_touch_at: null, last_outbound_at: iso(new Date()) });
  logEvent(c.id, 'human_from_phone', {});
}

// ---------- ответ бота ----------
const busy = new Set();
const attempts = new Map();
async function replyTo(contactId, opts = {}) {
  if (busy.has(contactId)) return;
  if (!getSetting('bot_enabled') && !opts.force) return; // ответим, когда бота включат: reply_due_at остаётся
  busy.add(contactId);
  try {
    const c = getContact(contactId);
    touchContact(contactId, { reply_due_at: null });
    if (!c || c.bot_paused || c.opted_out) return;
    const pending = db.prepare(`SELECT * FROM messages WHERE contact_id = ? AND direction = 'in' AND answered = 0 ORDER BY id`).all(c.id);
    if (!pending.length && !opts.force) return;

    if (pending.length) await wa.markReadTyping(pending[pending.length - 1].wa_id);
    const slots = freeSlots(6);
    if (opts.nudge) c.bot_hint = `Клиент молчит уже больше ${opts.nudge.hours} ч после твоего последнего сообщения. Это напоминание ${opts.nudge.n} из ${opts.nudge.max}. Напиши одно короткое ненавязчивое сообщение, чтобы вернуть его в разговор: не упрекай и не повторяй прошлый вопрос дословно, дай новый повод (цифру, пример, удобный вариант) и задай лёгкий вопрос. ${opts.nudge.n >= opts.nudge.max ? 'Это последнее напоминание: оставь дверь открытой без давления.' : ''}` + (c.bot_hint ? '\n' + c.bot_hint : '');
    let out = await brain.think({ contact: c, slots, scenarioKey: c.scenario || 'sales', meeting: plannedMeeting(c.id) });
    // бот сам выбирает сценарий по ситуации: если разговор лучше вести по другому — переключаемся и сразу отвечаем уже по нему
    const to = String(out.scenario || '').trim();
    if (to && to !== (c.scenario || 'sales') && scenarios.liveList().some(x => x.key === to)) {
      touchContact(c.id, { scenario: to, step: 0 });
      logEvent(c.id, 'scenario_switch', { from: c.scenario, to, name: scenarios.get(to).name });
      c.scenario = to; c.step = 0;
      out = await brain.think({ contact: c, slots, scenarioKey: to, meeting: plannedMeeting(c.id), noRoute: true });
    }
    // клиент мог дописать, пока модель думала: отвечаем только на то, что она видела, остальное возьмём следующим заходом
    if (pending.length) db.prepare(`UPDATE messages SET answered = 1 WHERE contact_id = ? AND direction = 'in' AND answered = 0 AND id <= ?`).run(c.id, pending[pending.length - 1].id);
    attempts.delete(contactId);
    const fresh = getContact(contactId);
    if (fresh.bot_paused || fresh.opted_out) return; // пока думали, диалог забрал человек или клиент отписался
    await applyDecision(fresh, out, slots);
  } catch (e) {
    const n = (attempts.get(contactId) || 0) + 1;
    attempts.set(contactId, n);
    logEvent(contactId, 'brain_error', { message: e.message, attempt: n });
    if (n < 3) touchContact(contactId, { reply_due_at: iso(new Date(Date.now() + n * 30000)) });
    else {
      attempts.delete(contactId);
      const c = getContact(contactId);
      touchContact(contactId, { needs_human: 1, needs_human_reason: 'Бот не смог ответить: ' + e.message });
      if (c) notify.needHuman(c, 'Бот не смог ответить: ' + e.message);
    }
  } finally { busy.delete(contactId); }
}

async function applyDecision(c, out, slots) {
  const fields = { ...safeJson(c.fields) };
  for (const [k, v] of Object.entries(out.fields || {})) if (v && String(v).trim()) fields[k] = String(v).trim().slice(0, 500);
  const patch = { fields: JSON.stringify(fields) };
  if (out.summary) patch.summary = String(out.summary).slice(0, 600);
  if (['A', 'B', 'C'].includes(out.abc)) patch.abc = out.abc;
  if (fields.name && !c.name) patch.name = fields.name;
  if (fields.company && !c.company) patch.company = fields.company;
  if (fields.position && !c.position) patch.position = fields.position;
  if (['replied', 'qualified'].includes(out.stage) && !['meeting_set', 'meeting_done'].includes(c.stage)) patch.stage = out.stage;
  const nSteps = scenarios.get(c.scenario || 'sales').steps.length;
  if (Number.isFinite(Number(out.step)) && Number(out.step) >= 1) patch.step = Math.min(nSteps, Math.round(Number(out.step)));
  const kbUsed = Array.isArray(out.kb_used) ? out.kb_used.map(String).filter(Boolean).slice(0, 4) : [];
  patch.kb_used = kbUsed.length ? JSON.stringify(kbUsed) : null;
  if (c.bot_hint) patch.bot_hint = null; // подсказка руководителя одноразовая

  const a = out.action || { type: 'none' };
  let msgs = (out.messages || []).map(cleanText).filter(Boolean).slice(0, 3);
  if (a.type === 'book_meeting') {
    const res = bookMeeting(c, a);
    if (res.ok) { patch.stage = 'meeting_set'; patch.step = nSteps; }
    else {
      // слот заняли или модель назвала время не из списка: не подтверждаем, предлагаем свободное
      const fresh = freeSlots(2);
      msgs = [fresh.length
        ? `Секунду, это время уже заняли. Могу предложить ${fresh.map(s => s.label).join(' или ')}, как вам?`
        : 'Уточню у менеджера свободное время и вернусь к вам'];
      if (!fresh.length) { Object.assign(patch, { needs_human: 1, needs_human_reason: 'Клиент готов к встрече, но свободных слотов нет' }); notify.needHuman(c, 'Клиент готов к встрече, но свободных слотов нет'); }
    }
  } else if (a.type === 'cancel_meeting') {
    if (cancelMeetings(c.id, a.reason || 'клиент отменил')) {
      patch.stage = 'qualified';
      notify.alert(`Клиент отменил встречу: ${c.name || '+' + c.phone} (${c.company || '—'}). ${a.reason || ''}`);
    }
  } else if (a.type === 'need_human') {
    Object.assign(patch, { needs_human: 1, needs_human_reason: a.reason || 'Бот просит подключиться', bot_paused: 1 });
    notify.needHuman({ ...c, ...patch }, a.reason);
  } else if (a.type === 'opt_out') {
    Object.assign(patch, { opted_out: 1, stage: 'optout', next_touch_at: null });
    cancelMeetings(c.id, 'клиент попросил не писать');
    logEvent(c.id, 'opt_out', {});
    msgs = msgs.slice(0, 1);
  } else if (a.type === 'nurture') {
    const days = Math.min(365, Math.max(1, Number(a.nurture_days) || getSetting('nurture').default_days));
    Object.assign(patch, { stage: 'nurture', next_touch_at: iso(new Date(Date.now() + days * DAY)), lost_reason: a.reason || null, touch_step: 0 });
  } else if (a.type === 'lost') {
    Object.assign(patch, { stage: 'lost', lost_reason: a.reason || null, next_touch_at: null });
  }
  touchContact(c.id, patch);
  logEvent(c.id, 'bot_decision', { stage: patch.stage || c.stage, action: a.type, step: patch.step ?? c.step, off_script: !!out.off_script, kb: kbUsed });
  // файлы уходят после первого сообщения; каждый файл одному клиенту только один раз
  const already = mediaSent(c.id);
  const media = [...new Set(Array.isArray(out.media) ? out.media : [])].filter(f => mediaAllowed(f, c.scenario) && !already.includes(f)).slice(0, 2);
  const buttons = [...new Set((Array.isArray(out.buttons) ? out.buttons : []).map(b => String(b).trim().slice(0, 25)).filter(Boolean))].slice(0, 3);
  const btn = buttons.length >= 2 ? buttons : null; // кнопки ставятся на последнее сообщение
  enqueueBubbles(c.id, msgs.slice(0, 1), 'bot', 0, msgs.length === 1 ? btn : null);
  media.forEach((file, i) => db.prepare('INSERT INTO outbox(contact_id, kind, payload, author, send_at) VALUES(?,?,?,?,?)')
    .run(c.id, 'media', JSON.stringify({ file }), 'bot', iso(new Date(Date.now() + 1200 + i * 1500))));
  enqueueBubbles(c.id, msgs.slice(1), 'bot', media.length ? 1500 + media.length * 2500 : 600, btn);
}

// Страховка стиля: убираем типичные признаки «машинного» текста, даже если модель их допустила
function cleanText(t) {
  return String(t || '')
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[-•*]\s+/gm, '').replace(/^#+\s*/gm, '')
    .replace(/\s+—\s+/g, ' - ').replace(/—/g, '-').replace(/[«»]/g, '"').replace(/…/g, '...')
    .replace(/\n{2,}/g, '\n').trim().slice(0, 900);
}

// Пузыри уходят по очереди с паузой «набора текста»
function enqueueBubbles(contactId, msgs, author = 'bot', offset = 0, buttons = null) {
  const sch = getSetting('schedule');
  let t = Date.now() + offset;
  for (const [i, text] of msgs.entries()) {
    const typing = Math.min(9000, Math.max(500, text.length * sch.typing_ms_per_char));
    t += i === 0 ? 300 : (config.sandbox() ? Math.min(typing, 1200) : typing);
    db.prepare('INSERT INTO outbox(contact_id, kind, payload, author, send_at) VALUES(?,?,?,?,?)')
      .run(contactId, 'text', JSON.stringify(buttons && i === msgs.length - 1 ? { text, buttons } : { text }), author, iso(new Date(t)));
  }
}

let flushing = false;
async function flushOutbox() {
  if (flushing) return; flushing = true;
  try {
    const due = db.prepare(`SELECT * FROM outbox WHERE sent = 0 AND send_at <= ? ORDER BY send_at, id LIMIT 30`).all(iso(new Date()));
    for (const item of due) {
      db.prepare('UPDATE outbox SET sent = 1 WHERE id = ?').run(item.id);
      const c = getContact(item.contact_id);
      if (!c) continue;
      if (item.author === 'bot' && c.bot_paused) continue; // диалог забрал человек: недосказанное ботом не шлём
      const pl = JSON.parse(item.payload);
      if (item.kind === 'media') await sendMediaNow(c, pl.file, pl.caption, item.author);
      else await sendTextNow(c, pl.text, item.author, pl.buttons ? { buttons: pl.buttons } : undefined);
    }
  } finally { flushing = false; }
}

// ---------- встречи ----------
function cancelMeetings(contactId, reason) {
  return db.prepare(`UPDATE meetings SET status = 'cancelled', outcome = ? WHERE contact_id = ? AND status = 'planned'`).run(reason, contactId).changes;
}

function bookMeeting(c, a) {
  const start = new Date(a.slot || '');
  if (isNaN(start)) return { ok: false };
  const cfg = getSetting('meetings');
  if (start.getTime() < Date.now() + Math.min(cfg.min_lead_hours, 1) * HOUR) return { ok: false };
  const moved = cancelMeetings(c.id, 'перенесена'); // перенос: старая встреча освобождает слот
  const manager = pickManager(start);
  if (!manager) return { ok: false };
  const format = a.format === 'offline' ? 'offline' : a.format === 'online' ? 'online' : cfg.default_format;
  const place = a.place || (format === 'offline' ? cfg.office_address : cfg.online_link) || null;
  const r = db.prepare(`INSERT INTO meetings(contact_id, manager_id, starts_at, format, place) VALUES(?,?,?,?,?)`)
    .run(c.id, manager.id, start.toISOString(), format, place);
  const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(r.lastInsertRowid);
  logEvent(c.id, 'meeting_booked', { meeting_id: meeting.id, manager_id: manager.id, moved: !!moved });
  notify.meetingBooked({ contact: getContact(c.id), meeting, manager, whenLabel: (moved ? 'ПЕРЕНОС на ' : '') + humanDate(start) });
  return { ok: true, meeting };
}

const greet = c => { const n = (c.name || '').trim().split(/\s+/)[0]; return n ? n + ', ' : ''; };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

async function meetingOutcome(meetingId, status, outcome) {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId);
  if (!m) throw new Error('Встреча не найдена');
  if (!['done', 'no_show', 'cancelled', 'planned'].includes(status)) throw new Error('Неизвестный статус');
  db.prepare('UPDATE meetings SET status = ?, outcome = ? WHERE id = ?').run(status, outcome || null, meetingId);
  const c = getContact(m.contact_id);
  if (!c) return;
  logEvent(c.id, 'meeting_' + status, { meeting_id: meetingId });
  if (status === 'done') touchContact(c.id, { stage: 'meeting_done', next_touch_at: null });
  if (status === 'no_show') {
    touchContact(c.id, { stage: 'qualified', bot_paused: 0, nudges: 0 });
    if (c.opted_out) return;
    const fresh = getContact(c.id);
    if (windowOpen(fresh)) enqueueBubbles(c.id, [cap(`${greet(fresh)}похоже, встретиться не получилось. Давайте подберём другое время?`)]);
    else await sendTemplateNow(fresh, 'noshow');
  }
  if (status === 'cancelled') touchContact(c.id, { stage: 'qualified' }); // отменил менеджер: клиенту он напишет сам
}

async function meetingReminders() {
  const now = Date.now();
  const rows = db.prepare(`SELECT * FROM meetings WHERE status = 'planned' AND starts_at > ?`).all(iso(new Date(now)));
  for (const m of rows) {
    const left = new Date(m.starts_at).getTime() - now;
    const c = getContact(m.contact_id);
    if (!c || c.opted_out) continue;
    const age = now - new Date(m.created_at.replace(' ', 'T') + 'Z').getTime();
    const dayBefore = !m.reminded_day && age > 6 * HOUR && left < 26 * HOUR && left > 4 * HOUR && inWindow(new Date(), '10:00', '20:00');
    const hourBefore = !m.reminded_hour && age > HOUR && left < 2 * HOUR && left > 10 * 60000;
    if (!dayBefore && !hourBefore) continue;
    db.prepare(`UPDATE meetings SET ${dayBefore ? 'reminded_day' : 'reminded_hour'} = 1 WHERE id = ?`).run(m.id);
    const when = shortWhen(m.starts_at);
    const link = m.format === 'online' && m.place ? ` Ссылка: ${m.place}` : (m.place ? ` Адрес: ${m.place}` : '');
    if (windowOpen(c)) enqueueBubbles(c.id, [cap(`${greet(c)}напоминаю про встречу ${when}.${link}`)]);
    else await sendTemplateNow(c, 'meeting_reminder', { when });
  }
}

// ---------- холодные кампании и касания ----------
function sentToday(campaignId) {
  return db.prepare(`SELECT COUNT(*) n FROM events WHERE type = 'cold_touch' AND created_at >= ? AND json_extract(data, '$.campaign') = ? AND json_extract(data, '$.step') = 0`)
    .get(iso(new Date(Date.now() - DAY)), campaignId).n;
}
// Через GREEN-API (и в песочнице) холодные сообщения берутся прямо из сценария: первое сообщение + дожимы.
// Через официальный API — одобренные Meta шаблоны из цепочки кампании.
const textMode = () => config.isGreen() || config.sandbox();
// Первое сообщение = шаблон №1 сценария (с вложением); шаблонов нет — первое сообщение пишет ИИ по цели и инструкциям
function scenarioChain(key) {
  const sc = scenarios.get(key || 'sales');
  if (!sc) return null;
  const t = scenarios.activeTemplates(sc)[0];
  const first = t ? { day: 0, text: [t.text, t.attach?.kind === 'link' ? t.attach.url : ''].filter(Boolean).join('\n'), attach: t.attach?.file ? t.attach : null } : { day: 0, ai: true };
  if (first.text === '' && first.attach) first.text = null; // шаблон только с вложением
  return [first, ...sc.followups.map(f => ({ day: f.day, text: f.text }))];
}
async function aiOpener(c) {
  const out = await brain.opener({ contact: c, slots: freeSlots(6), scenario: scenarios.get(c.scenario || 'sales') });
  return out.messages.map(cleanText).filter(Boolean).join('\n');
}
// Первое касание из сценария: текст (шаблон или ИИ) и вложение шаблона
async function sendFirst(c, link, opts) {
  let text = link.text;
  if (link.ai) {
    try { text = await aiOpener(c); } catch (e) { logEvent(c.id, 'brain_error', { message: 'Первое сообщение: ' + e.message }); return false; }
    if (!text) return false;
  }
  if (text && !(await sendColdText(c, text, opts))) return false;
  if (link.attach?.file) {
    const ok = await sendMediaNow(getContact(c.id), link.attach.file);
    if (!text) return ok;
  }
  return true;
}
function chainFor(c) {
  if (textMode()) { const ch = scenarioChain(c.scenario); if (ch) return ch; }
  if (c.campaign_id) {
    const camp = db.prepare('SELECT chain FROM campaigns WHERE id = ?').get(c.campaign_id);
    if (camp) return JSON.parse(camp.chain);
  }
  return defaults.chains[c.scenario] || defaults.chains.sales;
}

let lastColdSend = 0;
async function campaignTick() {
  const sch = getSetting('schedule');
  if (!getSetting('bot_enabled')) return;
  if (!config.sandbox() && !inWindow(new Date(), sch.send_from, sch.send_to, sch.send_days)) return;
  const green = config.isGreen() && !config.sandbox();
  // через GREEN-API не чаще одного первого сообщения в минуту: номер личный, блокировку за спам не отменить
  const gap = (config.sandbox() ? 1 : Math.max(sch.gap_between_sends_sec, green && !process.env.GREEN_NO_MIN_GAP ? 60 : 0)) * 1000;
  if (Date.now() - lastColdSend < gap) return;

  // 1) следующее касание по цепочке (только если кампания не на паузе), прогрев и «не ответил», у кого подошла дата
  const dueTouch = db.prepare(`SELECT * FROM contacts WHERE next_touch_at IS NOT NULL AND next_touch_at <= ? AND opted_out = 0 AND bot_paused = 0 ${green && !sch.green_followups ? 'AND last_inbound_at IS NOT NULL' : ''}
    AND ( stage IN ('nurture','silent')
       OR (stage IN ('new','contacted') AND (campaign_id IS NULL OR campaign_id IN (SELECT id FROM campaigns WHERE status = 'running'))) )
    ORDER BY next_touch_at LIMIT 1`).get(iso(new Date()));
  if (dueTouch) { lastColdSend = Date.now(); await nextTouch(dueTouch); return; }

  // 2) клиент замолчал посреди диалога: бот сам «добивает» по настройке сценария (через сколько часов, сколько раз).
  //    Напоминание пишет ИИ с учётом всей переписки; если окно WhatsApp закрыто (официальный API) — шаблон nudge.
  const quietRows = db.prepare(`SELECT * FROM contacts WHERE stage IN ('replied','qualified') AND opted_out = 0 AND bot_paused = 0 AND needs_human = 0
    AND reply_due_at IS NULL AND last_outbound_at IS NOT NULL AND (last_inbound_at IS NULL OR last_inbound_at < last_outbound_at) ORDER BY last_outbound_at LIMIT 50`).all();
  for (const quiet of quietRows) {
    const sil = scenarios.get(quiet.scenario || 'sales').silence || { hours: 48, max: 2 };
    if (quiet.nudges >= sil.max) {
      touchContact(quiet.id, { stage: 'nurture', touch_step: 0, next_touch_at: iso(new Date(Date.now() + getSetting('nurture').default_days * DAY)) });
      continue;
    }
    if (Date.now() - new Date(quiet.last_outbound_at).getTime() < sil.hours * HOUR) continue;
    lastColdSend = Date.now();
    const nudges = quiet.nudges + 1;
    touchContact(quiet.id, { nudges });
    let ok = false;
    if (windowOpen(quiet) || config.sandbox()) {
      const before = db.prepare(`SELECT COUNT(*) n FROM outbox WHERE contact_id = ?`).get(quiet.id).n;
      await replyTo(quiet.id, { force: true, nudge: { n: nudges, max: sil.max, hours: sil.hours } });
      ok = db.prepare(`SELECT COUNT(*) n FROM outbox WHERE contact_id = ?`).get(quiet.id).n > before;
      if (ok) logEvent(quiet.id, 'nudge', { n: nudges });
    } else ok = await sendTemplateNow(quiet, 'nudge');
    // при неудаче сдвигаем отметку, иначе застрянем на этом контакте
    if (!ok) touchContact(quiet.id, { last_outbound_at: iso(new Date()) });
    return;
  }

  // 3) новые контакты из запущенных кампаний. Через GREEN-API: не больше GREEN_DAILY_MAX в сутки на кампанию,
  //    одно первое сообщение человеку (без повторов молчащим) и только номерам, у которых есть WhatsApp
  for (const camp of db.prepare(`SELECT * FROM campaigns WHERE status = 'running'`).all()) {
    if (sentToday(camp.id) >= (green ? Math.min(camp.daily_limit, GREEN_DAILY_MAX) : camp.daily_limit)) continue;
    const c = db.prepare(`SELECT * FROM contacts WHERE list_id = ? AND stage = 'new' AND opted_out = 0 AND bot_paused = 0 AND campaign_id IS NULL ORDER BY id LIMIT 1`).get(camp.list_id);
    if (!c) {
      const left = db.prepare(`SELECT COUNT(*) n FROM contacts WHERE campaign_id = ? AND stage IN ('new','contacted')`).get(camp.id).n;
      if (!left) db.prepare(`UPDATE campaigns SET status = 'done' WHERE id = ?`).run(camp.id);
      continue;
    }
    lastColdSend = Date.now();
    if (green && !(await require('./greenapi').hasWhatsapp(c.phone).catch(() => true))) {
      touchContact(c.id, { campaign_id: camp.id, stage: 'lost', next_touch_at: null }); logEvent(c.id, 'no_whatsapp', {}); return;
    }
    touchContact(c.id, { campaign_id: camp.id, scenario: camp.scenario, touch_step: 0, send_fails: 0 });
    await coldStep(getContact(c.id), 0);
    return;
  }
}

async function coldStep(c, step) {
  const chain = chainFor(c);
  const link = chain[step];
  if (!link) { touchContact(c.id, { stage: 'silent', next_touch_at: iso(new Date(Date.now() + getSetting('nurture').revive_after_days * DAY)) }); return false; }
  const ok = link.text || link.ai || link.attach ? await sendFirst(c, link, { campaign: step === 0 }) : await sendTemplateNow(c, link.template, undefined, { campaign: step === 0 });
  if (!ok) {
    const after = getContact(c.id);
    if (after.stage === 'lost') return false;                         // номер без WhatsApp
    if (after.next_touch_at && after.next_touch_at > iso(new Date())) return false; // обработчик ошибки уже перенёс касание
    const fails = (after.send_fails || 0) + 1;
    touchContact(c.id, fails >= 3
      ? { stage: 'lost', lost_reason: 'не удалось отправить сообщение', next_touch_at: null, send_fails: fails }
      : { next_touch_at: iso(new Date(Date.now() + fails * HOUR)), send_fails: fails });
    return false;
  }
  logEvent(c.id, 'cold_touch', { campaign: c.campaign_id || null, step });
  if (step === 0) touchContact(c.id, { step: 1 });
  const next = chain[step + 1];
  const sch = getSetting('schedule');
  touchContact(c.id, next
    ? { stage: 'contacted', touch_step: step + 1, send_fails: 0, next_touch_at: iso(nextInWindow(new Date(Date.now() + Math.max(1, next.day - link.day) * DAY), sch.send_from, sch.send_to, sch.send_days)) }
    : { stage: 'contacted', touch_step: step + 1, send_fails: 0, next_touch_at: iso(new Date(Date.now() + 3 * DAY)) }); // через 3 дня тишины уйдёт в «Не ответил»
  return true;
}

async function nextTouch(c) {
  if (['new', 'contacted'].includes(c.stage)) {
    if (c.touch_step >= 99) { touchContact(c.id, { stage: 'silent', next_touch_at: null }); return; } // реанимация без ответа — больше не беспокоим
    return coldStep(c, c.touch_step);
  }
  // прогрев или «не ответил»: одно сообщение-реанимация
  touchContact(c.id, { scenario: c.scenario === 'zhk' || c.scenario === 'partners' ? c.scenario : 'revive' });
  const ok = await sendTemplateNow(getContact(c.id), 'revive_1');
  if (ok) {
    logEvent(c.id, 'revive_touch', {});
    touchContact(c.id, { stage: 'contacted', touch_step: 99, next_touch_at: iso(new Date(Date.now() + 7 * DAY)) });
  } else if (getContact(c.id).stage !== 'lost') touchContact(c.id, { next_touch_at: null });
}

// ---------- ручные действия из панели ----------
async function humanSend(contactId, text) {
  const c = getContact(contactId);
  if (!c) throw new Error('Контакт не найден');
  touchContact(contactId, { bot_paused: 1, needs_human: 0, reply_due_at: null });
  db.prepare(`UPDATE messages SET answered = 1 WHERE contact_id = ? AND direction = 'in'`).run(contactId);
  return sendTextNow(c, text, 'human');
}

// Подсказка боту от руководителя: учтётся в следующем ответе. replyNow — бот отвечает сразу.
async function setHint(contactId, text, replyNow) {
  const c = getContact(contactId);
  if (!c) throw new Error('Контакт не найден');
  const hint = String(text || '').trim().slice(0, 1500) || null;
  touchContact(c.id, { bot_hint: hint, ...(replyNow ? { bot_paused: 0, needs_human: 0 } : {}) });
  if (hint) insertMessage({ contact_id: c.id, direction: 'note', author: 'system', text: 'Подсказка боту: ' + hint });
  if (replyNow) { await replyTo(c.id, { force: true }); await flushOutbox(); }
  return getContact(c.id);
}

// Написать первым одному контакту: первое касание цепочки, дальше как в кампании
const FIRST_PER_DAY = 20;
const GREEN_DAILY_MAX = Number(process.env.GREEN_DAILY_MAX) || 100;
async function startManual(contactId, key, scenario, consent, opts = {}) {
  const c = getContact(contactId);
  if (!c) throw new Error('Контакт не найден');
  if (c.opted_out) throw new Error('Контакт просил не писать');
  const useText = textMode() && scenarioChain(scenario || c.scenario || 'sales');
  if (!useText && !templateByKey(key)) throw new Error('Нет такого шаблона');
  const green = config.isGreen() && !config.sandbox();
  if (green && !c.last_inbound_at) {
    // Через GREEN-API — только по одному, только тем, кто согласен (оставил заявку, знакомый, тест), и не больше лимита в день
    const today = db.prepare(`SELECT COUNT(*) n FROM events WHERE type = 'first_consented' AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')`).get().n;
    if (today >= FIRST_PER_DAY) throw new Error(`Лимит ${FIRST_PER_DAY} первых сообщений в сутки исчерпан`);
    if (!(await require('./greenapi').hasWhatsapp(c.phone).catch(() => true))) throw new Error('У этого номера нет WhatsApp');
  }
  touchContact(c.id, { scenario: scenario || c.scenario || 'sales' || 'sales', campaign_id: null });
  const first = useText ? scenarioChain(scenario || c.scenario || 'sales')[0] : null;
  const ok = first ? await sendFirst(getContact(c.id), opts.text ? { ...first, ai: false, text: opts.text } : first, { consented: true }) : await sendTemplateNow(getContact(c.id), key, undefined, { consented: true });
  if (ok && green && !c.last_inbound_at) logEvent(c.id, 'first_consented', {});
  if (!ok) return false;
  logEvent(c.id, 'cold_touch', { campaign: null, step: 0 });
  const chain = chainFor(getContact(c.id));
  const sch = getSetting('schedule');
  const gapDays = chain[1] ? Math.max(1, chain[1].day - chain[0].day) : 3;
  touchContact(c.id, { stage: 'contacted', step: 1, touch_step: chain[1] ? 1 : 99, send_fails: 0, bot_paused: 0,
    next_touch_at: iso(nextInWindow(new Date(Date.now() + gapDays * DAY), sch.send_from, sch.send_to, sch.send_days)) });
  return true;
}

module.exports = {
  recordInbound, recordStatus, recordEcho, replyTo, flushOutbox, campaignTick, meetingReminders, meetingOutcome,
  humanSend, startManual, setHint, sendTemplateNow, scenarioChain, renderTemplate, getContact, windowOpen, enqueueBubbles, STOP_RE,
};
