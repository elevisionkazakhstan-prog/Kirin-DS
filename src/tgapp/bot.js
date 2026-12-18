'use strict';
// Telegram-бот: принимает текст, голос и фото, ищет контакты, отвечает и открывает приложение.
const store = require('./store');
const runs = require('./runs');
const media = require('./media');

const API = (token, method) => `https://api.telegram.org/bot${token}/${method}`;

async function tg(method, body, timeout = 30000) {
  const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
  if (!token) throw new Error('BOT_TOKEN не задан');
  const res = await fetch(API(token, method), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(timeout) });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || res.status}`);
  return data.result;
}
async function send(chatId, text, extra = {}) {
  return tg('sendMessage', { chat_id: chatId, text: String(text || '').slice(0, 4096), parse_mode: undefined, link_preview_options: { is_disabled: true }, ...extra });
}
async function sendTyping(chatId) { tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {}); }

function app() { const u = process.env.WEBAPP_URL || process.env.APP_URL || ''; return /^https:\/\//i.test(u) ? u : ''; }
function openButton(text = '📱 Открыть приложение') { const u = app(); return u ? [[{ text, web_app: { url: u } }]] : undefined; }

function who(from) { return store.user(from.id, { username: from.username, first_name: from.first_name, last_name: from.last_name }); }

async function download(fileId) {
  const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
  const f = await tg('getFile', { file_id: fileId });
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`, { signal: AbortSignal.timeout(45000) });
  if (!res.ok) throw new Error('Не скачался файл из Telegram');
  return Buffer.from(await res.arrayBuffer());
}

const ACK = {
  site: q => `🔍 Изучаю сайт ${String(q || '').replace(/^https?:\/\//, '')} — ищу всех людей компании (ФИО, должность, контакты).\nЭто займёт минуту — пришлю список.`,
  company: q => `🔍 Ищу компанию «${q}» и её людей. Займёт до минуты — пришлю список.`,
  niche: q => `🔍 Ищу компании в нише «${q}» и их людей. Займёт до минуты.`,
  person: q => `🔍 Ищу человека «${q}». Займёт до минуты.`,
};
async function sendResult(chatId, userId, sid, searchId, intent) {
  const s = store.getSearch(searchId);
  if (!s || s.status !== 'done' || !s.result) {
    const err = (s && s.error) || 'Поиск не удался';
    store.addMessage(sid, userId, 'assistant', 'Не получилось: ' + err, { search_id: searchId });
    await send(chatId, 'Не получилось: ' + err + '\nПопробуйте сформулировать иначе.', { reply_markup: { inline_keyboard: openButton('📱 Открыть приложение') || [] } });
    return;
  }
  const result = s.result;
  const brief = runs.brief(result, intent.kind === 'site' ? 40 : 8);
  const phones = runs.withPhones(result), emails = runs.withEmails(result);
  const tail = `\n\nВсего людей и контактов: ${(result.contacts || []).length}, с телефоном: ${phones}, с email: ${emails}.\nПолный список, скачивание в Excel/TXT и рассылка — в приложении.`;
  let brain = '';
  try { brain = await require('./llm').summarize(result, intent, brief); } catch (e) { brain = ''; }
  const out = brain ? `${brain}\n\n${brief}${tail}` : brief + tail;
  store.addMessage(sid, userId, 'assistant', out, { search_id: searchId });
  const kb = [...(openButton() || [])];
  if ((result.contacts || []).some(x => x.void_prompt)) kb.push([{ text: '🔎 Открыть @Voidtebot', url: 'https://t.me/Voidtebot' }]);
  await send(chatId, out, { reply_markup: kb.length ? { inline_keyboard: kb } : undefined });
}
async function askSearch(chatId, userId, sessionId, text) {
  const intent = await runs.parseIntent(text);
  const { sessionId: sid, searchId, reply } = runs.create(userId, sessionId, text, intent);
  if (!searchId) { await send(chatId, reply, { reply_markup: { inline_keyboard: openButton() || [] } }); return sid; }
  store.addMessage(sid, userId, 'assistant', 'Запустил поиск…', { search_id: searchId });
  await sendTyping(chatId);
  // сразу отвечаем, чтобы человек не ждал в тишине, пока идёт поиск
  if (intent.kind !== 'void') {
    const ack = (ACK[intent.kind] || (q => `🔍 Ищу: ${q}. Займёт до минуты.`))(intent.query);
    send(chatId, ack).catch(() => {});
  }
  await runs.runSearch(searchId, intent);
  await sendResult(chatId, userId, sid, searchId, intent);
  return sid;
}

// после перезапуска сервиса доделываем поиски, которые не успели завершиться
async function resumeStale(minutes = 30) {
  let list = [];
  try { list = store.runningSearches(minutes); } catch (e) { console.log('[bot] resume:', e.message); return 0; }
  for (const s of list) {
    const intent = { kind: s.kind, query: s.query };
    try {
      console.log('[bot] доделываю поиск после перезапуска', s.id, s.kind, s.query);
      await send(Number(s.user_id), 'Поиск шёл, пока сервис обновлялся — продолжаю и сейчас пришлю список.');
      await sendTyping(Number(s.user_id));
    } catch { /* пользователь мог закрыть бота */ }
    runs.runSearch(s.id, intent) // запускаем и не ждём: остальные поиски тоже должны идти
      .then(async () => {
        try { await sendResult(Number(s.user_id), Number(s.user_id), s.session_id, s.id, intent); }
        catch (e) { console.log('[bot] resume reply:', e.message); }
      }).catch(e => console.log('[bot] resume run:', e.message));
  }
  return list.length;
}

async function handleUpdate(u) {
  const msg = u.message || u.edited_message;
  if (!msg || !msg.from) return;
  const chatId = msg.chat.id;
  const from = msg.from;
  const urow = who(from);
  const text = (msg.text || msg.caption || '').trim();
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? '@' + from.username : String(from.id));
  const isOwner = urow.role === 'owner';
  console.log(`[bot] msg ${from.id} ${from.username ? '@' + from.username : ''} (${urow.role}/${urow.status})${msg.chat && msg.chat.type !== 'private' ? ' chat=' + msg.chat.type : ''}: ${(text || (msg.voice ? '<voice>' : msg.photo ? '<photo>' : '<other>')).slice(0, 140)}`);
  const sessionRow = () => {
    const list = store.sessions(from.id);
    return list[0] ? list[0].id : store.session(from.id).id;
  };

  // /start <payload>: приглашение или открытие приложения
  if (text.startsWith('/start')) {
    const payload = text.split(/\s+/)[1] || '';
    let note = '';
    if (/^inv_/.test(payload)) {
      const ok = store.useInvite(payload.replace(/^inv_/, ''), from.id);
      if (ok) { store.setStatus(from.id, 'active'); urow.status = 'active'; note = 'Код принят — доступ открыт ✅\n'; }
      else note = 'Код не найден или уже использован. Попросите новое приглашение.\n';
    }
    if (urow.status === 'pending') note += 'Доступ ещё не открыт. Введите код из приглашения.\n';
    await send(chatId, `${note}Здравствуйте, ${from.first_name || 'добрый день'}! 👋\n\nЯ помогу найти людей компаний: пришлите ссылку на сайт компании — найду всех её людей (ФИО, должность, контакты). Можно и название компании, человека или нишу. Можно записать голосовое или прислать фото/скриншот.\n\n${isOwner ? 'Пригласить сотрудников: команда /invite\n' : ''}Полный интерфейс — в приложении.`, {
      reply_markup: { inline_keyboard: openButton() || [] },
    });
    await tg('setChatMenuButton', { chat_id: chatId, menu_button: app() ? { type: 'web_app', text: 'Контакты', web_app: { url: app() } } : { type: 'commands', commands: [{ command: 'start', description: 'Начать' }] } }).catch(() => {});
    return;
  }
  if (text === '/help') {
    await send(chatId, 'Пришлите ссылку на сайт компании — найду всех людей: ФИО, должность, контакты. Можно название компании («BI Group»), человека («Иван Петров, Kaspi») или нишу («стоматологии Алматы»). Пришлите голосовое или фото — распознаю. Ссылку на отчёт @Voidtebot пришлите прямо в чат — прикреплю телефоны.\n' + (isOwner ? '\n/invite — ссылка для сотрудника\n/people — пользователи\n/app — открыть приложение' : ''), { reply_markup: { inline_keyboard: openButton() || [] } });
    return;
  }
  if (text === '/app') { const a = app(); await send(chatId, a ? 'Приложение: ' + a : 'Приложение не настроено: нет WEBAPP_URL'); return; }
  if (text === '/invite' && isOwner) {
    const code = store.invite(from.id, '');
    const botUser = process.env.BOT_USERNAME || '';
    const link = botUser ? `https://t.me/${botUser}?start=inv_${code}` : `Код приглашения: ${code}`;
    const appLink = app();
    await send(chatId, `Приглашение для сотрудника (одноразовое, 7 дней):\n${link}\n\nОн запускает бота, жмёт Start — доступ откроется сам.\nИли кнопка «Открыть приложение» (нужна подпись): ${appLink || '—'}`);
    return;
  }
  if (text === '/people' && isOwner) {
    const rows = store.listUsers().slice(0, 30).map(x => `${x.first_name || ''} ${x.last_name || ''} ${x.username ? '@' + x.username : ''} — ${x.role}/${x.status}`.trim());
    await send(chatId, rows.length ? 'Пользователи:\n' + rows.join('\n') : 'Пока никого.');
    return;
  }
  if (text === '/ready' && isOwner) { await send(chatId, 'Готово.'); return; }

  // доступ
  if (urow.status === 'pending') {
    console.log(`[bot] pending user ${from.id}: «${text.slice(0, 80)}»`);
    const codeRaw = text.replace(/^\/start\s+/, '').replace(/^inv_/, '').trim();
    if (codeRaw && store.useInvite(codeRaw, from.id)) {
      store.setStatus(from.id, 'active');
      await send(chatId, 'Код принят, доступ открыт. Напишите компанию, человека или нишу.');
      return;
    }
    if (!text.startsWith('/start')) await send(chatId, 'Доступ ещё не открыт. Пришлите код приглашения (например «a1b2c3d4e5f6»), который вам дал руководитель.');
    return;
  }
  if (urow.status !== 'active') { await send(chatId, 'Доступ закрыт. Напишите руководителю.'); return; }

  // приветствие — не ищем компанию с названием «привет»
  if (/^(привет|здравствуй(те)?|хай|hello|hi|салам|салем|доброе утро|добрый день|добрый вечер|ассаламу\s*алейкум)[!.,\s]*$/i.test(text)) {
    await send(chatId, `Здравствуйте, ${from.first_name || 'добрый день'}! 👋\n\nПришлите ссылку на сайт компании — например https://bi.group — и я найду всех её людей: ФИО, должность и контакты.\n\nМожно и просто название компании, ФИО или нишу («BI Group», «стоматологии Алматы»).\n\nПолный интерфейс — в приложении.`, { reply_markup: { inline_keyboard: openButton() || [] } });
    return;
  }

  try {
    // голосовое
    if (msg.voice || msg.audio) {
      await sendTyping(chatId);
      if (!media.configured()) { await send(chatId, 'Голосовые недоступны: в приложении не задан ключ Gemini (Настройки → Распознавание).'); return; }
      const buf = await download(msg.voice ? msg.voice.file_id : msg.audio.file_id);
      const mime = (msg.voice || msg.audio).mime_type || 'audio/ogg';
      const recognized = await media.transcribe(buf, mime);
      await send(chatId, `🎙 «${recognized.slice(0, 300)}»`);
      await askSearch(chatId, from.id, sessionRow(), recognized);
      return;
    }
    // фото/скриншот
    if (msg.photo && msg.photo.length) {
      await sendTyping(chatId);
      if (!media.configured()) { await send(chatId, 'Фото недоступны: в приложении не задан ключ Gemini (Настройки → Распознавание).'); return; }
      const best = msg.photo[msg.photo.length - 1];
      const buf = await download(best.file_id);
      const recognized = await media.fromImage(buf, 'image/jpeg');
      await send(chatId, `📷 «${recognized.slice(0, 300)}»`);
      const lines = recognized.split(/\n+/).map(x => x.trim()).filter(Boolean);
      if (lines.length > 1 && /компан|фирм|список/i.test(text) === false) {
        // несколько названий в одном фото — ищем пачкой до 10
        await askSearch(chatId, from.id, sessionRow(), 'найди компании: ' + lines.slice(0, 10).join(', '));
      } else await askSearch(chatId, from.id, sessionRow(), recognized);
      return;
    }
    if (msg.document && /^image\//.test(msg.document.mime_type || '')) {
      await sendTyping(chatId);
      if (!media.configured()) { await send(chatId, 'Фото недоступны: в приложении не задан ключ Gemini.'); return; }
      const buf = await download(msg.document.file_id);
      const recognized = await media.fromImage(buf, msg.document.mime_type);
      await send(chatId, `📷 «${recognized.slice(0, 300)}»`);
      await askSearch(chatId, from.id, sessionRow(), recognized);
      return;
    }
    if (!text) { await send(chatId, 'Пришлите текст, голосовое или фото.'); return; }
    // код приглашения текстом
    if (/^[A-Za-z0-9_-]{10,16}$/.test(text) && !/^https?:/.test(text)) {
      if (store.useInvite(text, from.id)) { await send(chatId, 'Код принят.'); return; }
    }
    await sendTyping(chatId);
    await askSearch(chatId, from.id, sessionRow(), text);
  } catch (e) {
    await send(chatId, 'Ошибка: ' + (e.message || e)).catch(() => {});
  }
}

let stopped = false;
async function startPolling() {
  const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
  if (!token) { console.log('[bot] BOT_TOKEN не задан — бот не запущен, работает только приложение'); return; }
  let offset = 0;
  try { await tg('deleteWebhook', { drop_pending_updates: false }); } catch { /* не критично */ }
  (async () => {
    while (!stopped) {
      try {
        const res = await fetch(API(token, 'getUpdates') + `?timeout=25&offset=${offset}`, { signal: AbortSignal.timeout(45000) });
        const data = await res.json().catch(() => ({}));
        if (data.ok && Array.isArray(data.result)) {
          for (const u of data.result) {
            offset = u.update_id + 1;
            handleUpdate(u).catch(e => console.error('[bot]', e.message));
          }
        } else if (!data.ok && /409|terminated|webhook/i.test(String(data.description || ''))) {
          await new Promise(r => setTimeout(r, 2000));
        } else await new Promise(r => setTimeout(r, 1000));
      } catch (e) { await new Promise(r => setTimeout(r, 1500)); }
    }
  })();
  console.log('[bot] polling started');
  resumeStale().then(n => { if (n) console.log('[bot] возобновлено поисков:', n); }).catch(() => {});
}
function stop() { stopped = true; }

function start() { if (process.env.TG_BOT_POLL === 'off') return; return startPolling(); }
module.exports = { start, startPolling, stop, tg, send, handleUpdate, askSearch, sendResult, resumeStale };
