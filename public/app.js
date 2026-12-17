'use strict';
// Elevision Sales System: поиск клиентов + WhatsApp-бот (версия 3.0). Без сборки: обычный JS.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const main = $('#main');
const STAGE_LABEL = {
  new: 'В базе', contacted: 'Написали', replied: 'Отвечает', qualified: 'Интерес есть', meeting_set: 'Встреча назначена',
  meeting_done: 'Встреча прошла', nurture: 'Вернуться позже', silent: 'Не ответил', lost: 'Отказ', optout: 'Не писать',
};
const STAGE_TONE = { qualified: 'blue', meeting_set: 'green', meeting_done: 'green', lost: 'red', optout: 'red', nurture: 'amber', silent: 'amber' };
const state = { mode: {}, timer: null, dialog: { id: null, filter: 'dialogs', q: '' }, settingsTab: 'bot', scenarios: [], page: '' };
let SCEN = {};

// ---------- сеть ----------
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { showLogin(); throw new Error('Нужно войти'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Ошибка ' + res.status);
  return data;
}
function toast(text, err) {
  const el = document.createElement('div'); el.className = 'toast' + (err ? ' err' : ''); el.textContent = text;
  $('#toasts').append(el); setTimeout(() => el.remove(), err ? 6000 : 3200);
}
const safe = fn => async (...a) => { try { await fn(...a); } catch (e) { if (e.message !== 'Нужно войти') toast(e.message, true); } };

function modal(html, onMount, wide) {
  const m = $('#modal'); m.hidden = false; const card = $('.modal-card', m); card.classList.toggle('wide', !!wide); card.innerHTML = html;
  const close = () => { m.hidden = true; document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  m.onclick = e => { if (e.target === m) close(); };
  $$('[data-close]', m).forEach(b => b.onclick = close);
  onMount?.(card, close);
  $('input, textarea, select, button.primary', m)?.focus();
}
function confirmBox(title, text, okText = 'Подтвердить', danger) {
  return new Promise(resolve => modal(`<h2>${esc(title)}</h2><p class="muted">${text}</p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary ${danger ? 'danger' : ''}" id="okBtn">${esc(okText)}</button></div>`,
    (el, close) => { $('#okBtn', el).onclick = () => { close(); resolve(true); }; $$('[data-close]', el).forEach(b => b.addEventListener('click', () => resolve(false))); }));
}

// ---------- время ----------
const toDate = s => new Date(s.includes?.('T') ? s : s + 'Z');
const fmtTime = s => toDate(s).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' });
const fmtDay = s => toDate(s).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long', timeZone: 'Asia/Almaty' });
function ago(s) {
  if (!s) return '';
  const d = toDate(s), m = (Date.now() - d) / 60000;
  if (m < 1) return 'сейчас'; if (m < 60) return Math.round(m) + ' мин';
  if (m < 1440) return fmtTime(s);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'Asia/Almaty' });
}
const pct = (a, b) => b ? Math.round(a / b * 100) + '%' : '—';
const stageChip = s => `<span class="chip ${STAGE_TONE[s] || ''}">${esc(STAGE_LABEL[s] || s)}</span>`;
const kpi = (label, value, sub) => `<div class="card kpi"><span class="label">${label}</span><span class="value">${value}</span><span class="sub">${sub || ''}</span></div>`;
const who = c => esc(c.name || '+' + c.phone);

// ---------- вход ----------
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; }
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: e.target.password.value }) });
  const d = await res.json();
  if (!res.ok) { $('#loginError').textContent = d.error; return; }
  $('#login').hidden = true; boot();
};
$('#logoutBtn').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); showLogin(); };

// ---------- общий статус ----------
async function refreshStatus() {
  const o = await api('/overview?days=1');
  state.mode = o.mode; state.overview = o;
  const sw = $('#botSwitch');
  sw.classList.toggle('off', !o.mode.botEnabled);
  sw.setAttribute('aria-pressed', String(o.mode.botEnabled));
  $('.label', sw).textContent = o.mode.botEnabled ? 'Бот работает' : 'Бот на паузе';
  $('.hint', sw).textContent = o.mode.botEnabled ? 'нажмите, чтобы остановить всё' : 'нажмите, чтобы запустить';
  const wa = o.mode.sandbox ? ['amber', 'Песочница', 'WhatsApp не подключён: сообщения никуда не уходят']
    : o.mode.waState && o.mode.waState !== 'authorized' ? ['red', 'WhatsApp отключён', 'Отсканируйте QR в кабинете GREEN-API']
    : ['green', 'WhatsApp', 'Подключён через ' + o.mode.provider];
  $('#modeBadges').innerHTML = `<span class="chip ${wa[0]}" title="${esc(wa[2])}">${wa[1]}</span>` +
    (o.mode.mockBrain ? '<span class="chip amber" title="Нет ключа ИИ: бот отвечает простыми правилами">Демо-мозг</span>' : `<span class="chip green" title="${esc(o.mode.brain || '')}">ИИ</span>`);
  const b = $('#humanBadge'); b.hidden = !o.needHuman.length; b.textContent = o.needHuman.length;
}
$('#botSwitch').onclick = safe(async () => {
  const on = !state.mode.botEnabled;
  if (!on && !(await confirmBox('Остановить бота?', 'Бот перестанет отвечать и писать первым. Входящие сохранятся, их можно разобрать вручную.', 'Остановить', true))) return;
  await api('/settings', { method: 'PUT', body: { bot_enabled: on } });
  toast(on ? 'Бот запущен' : 'Бот остановлен'); refreshStatus();
});
async function loadScenarios() {
  const r = await api('/scenarios'); state.scenarios = r.scenarios; state.inboundScenario = r.inbound; state.outboundScenario = r.outbound; state.scenUsage = r.usage;
  SCEN = Object.fromEntries(r.scenarios.map(s => [s.key, s.name]));
  return r;
}

// ---------- живые обновления (сервер сам сообщает об изменениях) ----------
const live = { handlers: new Set(), es: null };
function onLive(fn) { live.handlers.add(fn); return () => live.handlers.delete(fn); }
function connectLive() {
  if (live.es) live.es.close();
  live.es = new EventSource('/api/stream');
  live.es.onmessage = e => { let d; try { d = JSON.parse(e.data); } catch { return; } live.handlers.forEach(fn => safe(fn)(d)); };
  live.es.onerror = () => { $('#liveDot')?.classList.add('off'); };
  live.es.onopen = () => { $('#liveDot')?.classList.remove('off'); };
}

// ---------- роутер ----------
let unsub = null;
function route() {
  clearInterval(state.timer); unsub?.(); unsub = null;
  const [, page = 'leads', arg] = location.hash.split('/');
  state.page = page;
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  (PAGES[page] || PAGES.leads)(arg);
  main.focus({ preventScroll: true });
}
window.addEventListener('hashchange', safe(route));

// =====================================================================
// ПУЛЬТ: что происходит прямо сейчас
// =====================================================================
async function livePage() {
  const [l, o] = await Promise.all([api('/live?limit=40'), api('/overview?days=1')]);
  state.mode = o.mode;
  const banners = [];
  if (o.mode.sandbox) banners.push(`<div class="alert-banner amber"><b>Песочница.</b>&nbsp;WhatsApp не подключён: сообщения никуда не уходят. Проверить бота можно в «Диалогах»: там есть поле «написать как клиент».</div>`);
  if (o.mode.waState && o.mode.waState !== 'authorized') banners.push(`<div class="alert-banner red"><b>WhatsApp отключён (${esc(o.mode.waState)}).</b>&nbsp;Откройте кабинет GREEN-API и отсканируйте QR-код с рабочего телефона.</div>`);
  if (!o.mode.botEnabled) banners.push(`<div class="alert-banner amber"><b>Бот на паузе.</b>&nbsp;Он не отвечает и не пишет первым. Включить: кнопка слева внизу.</div>`);
  if (o.lastErrors.some(e => e.type === 'campaigns_auto_paused')) banners.push(`<div class="alert-banner red"><b>WhatsApp ограничил отправку, рассылки на паузе.</b>&nbsp;Снизьте лимит в день и проверьте первое сообщение сценария.</div>`);
  const err = o.lastErrors.find(e => e.type === 'brain_error' && Date.now() - toDate(e.created_at) < 3600e3);
  if (err) banners.push(`<div class="alert-banner red"><b>ИИ не смог ответить.</b>&nbsp;${esc(JSON.parse(err.data || '{}').message || '')}</div>`);

  main.innerHTML = `
  <div class="page-head"><div><h1>Пульт <span class="live-dot" id="liveDot" title="Обновляется само"></span></h1><p>Что бот делает прямо сейчас. Обновляется само, ничего нажимать не нужно</p></div></div>
  ${banners.join('')}
  <div class="grid g4">
    ${kpi('Диалогов сегодня', l.today.dialogs, `${l.today.inbound} сообщений от клиентов`)}
    ${kpi('Бот ответил', l.today.bot, 'сообщений за сегодня')}
    ${kpi('Написали первыми', l.today.first, 'по рассылке сегодня')}
    ${kpi('Встреч назначено', l.today.meetings, 'сегодня')}
  </div>
  <div class="grid g-main" style="margin-top:16px">
    <div class="card"><div class="row"><h2 style="margin:0">Живая лента</h2><span class="spacer"></span>${l.thinking.length ? `<span class="chip blue">бот пишет: ${l.thinking.map(who).join(', ')}</span>` : ''}</div>
      <div class="feed" style="margin-top:10px">${l.feed.length ? l.feed.map(m => `
        <div class="feed-row" data-open="${m.contact_id}">
          <span class="feed-who">${m.direction === 'in' ? '👤 ' + who(m) : m.author === 'human' ? '🧑‍💼 Менеджер → ' + who(m) : m.author === 'system' ? '📝 ' + who(m) : '🤖 Бот → ' + who(m)}</span>
          <span class="feed-tx ${m.direction}">${esc(m.text.slice(0, 220))}</span>
          <span class="feed-tm">${ago(m.created_at)}${m.status === 'failed' ? ' <span class="chip red">не ушло</span>' : ''}</span>
        </div>`).join('') : '<div class="empty"><b>Пока тихо</b>Как только клиент напишет или бот начнёт рассылку, сообщения появятся здесь</div>'}</div>
    </div>
    <div class="stack">
      <div class="card"><h2>Нужен человек</h2>
        ${o.needHuman.length ? o.needHuman.map(c => `<div class="list-item" data-open="${c.id}"><span class="chip red">!</span>
          <div><b>${who(c)}</b> <small>${esc(c.company || '')}</small><br><small>${esc(c.needs_human_reason || '')}</small></div></div>`).join('')
          : '<div class="empty"><b>Всё спокойно</b>Бот справляется сам</div>'}
      </div>
      <div class="card"><h2>Ближайшие встречи</h2>
        ${o.upcoming.length ? o.upcoming.map(m => `<div class="list-item" data-open="${m.contact_id}"><div class="when">${esc(m.when.split(', ').slice(1).join(', '))}</div>
          <div><b>${who(m)}</b><br><small>${esc(m.company || '')} · ${esc(m.manager || 'без менеджера')}</small></div></div>`).join('')
          : '<div class="empty"><b>Пока нет</b>Появятся, когда бот договорится с клиентом</div>'}
      </div>
    </div>
  </div>`;
  $$('[data-open]', main).forEach(el => el.onclick = () => location.hash = '#/dialogs/' + el.dataset.open);
  let t; unsub = onLive(() => { clearTimeout(t); t = setTimeout(safe(async () => { if (state.page === 'live') { await livePage(); refreshStatus(); } }), 600); });
}

// =====================================================================
// ДИАЛОГИ: наблюдение и вмешательство
// =====================================================================
async function dialogs(id) {
  if (id) state.dialog.id = Number(id);
  if (!state.scenarios.length) await loadScenarios();
  main.innerHTML = `
  <div class="page-head"><div><h1>Диалоги</h1><p>Все переписки в реальном времени. Любой диалог можно забрать себе или подсказать боту, что делать</p></div>
    <div class="row"><a class="btn ghost" href="/api/export/contacts.csv">Выгрузить в Excel</a><button class="btn" id="newContact">+ Контакт</button></div></div>
  <div class="dialogs">
    <div class="d-list">
      <div class="tools">
        <input type="search" id="dq" placeholder="Имя, компания или телефон" value="${esc(state.dialog.q)}" aria-label="Поиск">
        <div class="seg" role="group" aria-label="Фильтр">
          ${[['dialogs', 'С ответом'], ['human', 'Нужен я'], ['active', 'Тёплые'], ['all', 'Все']].map(([k, l]) => `<button data-f="${k}" class="${state.dialog.filter === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="d-items" id="dItems"></div>
    </div>
    <div class="chat" id="chat"><div class="empty" style="margin:auto"><b>Выберите диалог</b>Слева все переписки бота</div></div>
    <div class="d-card" id="dCard"></div>
  </div>`;
  $$('.seg button', main).forEach(b => b.onclick = () => { state.dialog.filter = b.dataset.f; $$('.seg button', main).forEach(x => x.classList.toggle('on', x === b)); loadList(); });
  let t; $('#dq').oninput = e => { clearTimeout(t); t = setTimeout(() => { state.dialog.q = e.target.value; loadList(); }, 250); };
  $('#newContact').onclick = newContactModal;
  await loadList();
  if (state.dialog.id) await openDialog(state.dialog.id);
  let lt; unsub = onLive(d => {
    clearTimeout(lt); lt = setTimeout(safe(async () => {
      if (state.page !== 'dialogs') return;
      await loadList(true);
      if (state.dialog.id && (!d.contacts.length || d.contacts.includes(state.dialog.id))) await openDialog(state.dialog.id, true);
    }), 250);
  });
  state.timer = setInterval(safe(async () => { if (state.dialog.id) await openDialog(state.dialog.id, true); }), 15000); // запасной вариант, если поток оборвался
}
async function loadList() {
  const f = state.dialog.filter;
  const rows = await api(`/contacts?${f !== 'all' ? 'filter=' + f : ''}&q=${encodeURIComponent(state.dialog.q)}`);
  const box = $('#dItems'); if (!box) return;
  const scroll = box.scrollTop;
  box.innerHTML = rows.length ? rows.map(c => `<div class="d-item ${c.id === state.dialog.id ? 'on' : ''}" data-id="${c.id}" tabindex="0">
    <span class="nm">${who(c)}${c.company ? ' · <span class="muted">' + esc(c.company) + '</span>' : ''}</span>
    <span class="tm">${ago(c.last_inbound_at || c.last_outbound_at || c.created_at)}</span>
    <span class="lt">${c.unread ? '<b class="unread">' + c.unread + '</b> ' : ''}${esc(c.last_text || 'нет сообщений')}</span>
    <span class="tags">${stageChip(c.stage)}${c.needs_human ? '<span class="chip red">Нужен человек</span>' : c.bot_paused ? '<span class="chip blue">Веду я</span>' : '<span class="chip">🤖 бот</span>'}</span>
  </div>`).join('') : `<div class="empty"><b>Пусто</b>${f === 'human' ? 'Бот ни у кого не просит помощи' : 'Загрузите базу в «Рассылке» или дождитесь входящих'}</div>`;
  box.scrollTop = scroll;
  $$('.d-item', box).forEach(el => { el.onclick = el.onkeydown = e => { if (e.type === 'keydown' && e.key !== 'Enter') return; state.dialog.id = +el.dataset.id; history.replaceState(null, '', '#/dialogs/' + el.dataset.id); $$('.d-item', box).forEach(x => x.classList.toggle('on', x === el)); openDialog(state.dialog.id); }; });
}

function stepsBar(c) {
  const s = c.scenarioInfo; if (!s || !s.steps.length) return '';
  const cur = Math.min(c.step || 0, s.steps.length);
  return `<div class="steps-bar" title="Где сейчас разговор по сценарию «${esc(s.name)}»">
    <span class="sb-name"><a href="#/scenarios/${esc(s.key)}">${esc(s.name)}</a></span>
    ${s.steps.map((t, i) => `<span class="sb-step ${i + 1 < cur ? 'done' : i + 1 === cur ? 'cur' : ''}">${i + 1}. ${esc(t)}</span>`).join('')}
  </div>`;
}

async function openDialog(id, silent) {
  const c = await api('/contacts/' + id);
  const chat = $('#chat'); if (!chat) return;
  const msgsEl = $('.msgs', chat);
  const atBottom = !msgsEl || msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 60;
  let lastDay = '';
  const bubbles = c.messages.map(m => {
    const day = fmtDay(m.created_at); const sep = day !== lastDay ? `<div class="day-sep">${esc(day)}</div>` : ''; lastDay = day;
    if (m.direction === 'note') return `${sep}<div class="note-line">📝 ${esc(m.text)} · ${fmtTime(m.created_at)}</div>`;
    const by = m.direction === 'out' ? (m.author === 'human' ? 'Вы / менеджер' : m.template ? 'Бот · шаблон' : 'Бот') : '';
    const ticks = m.direction === 'out' ? ({ sent: '✓', delivered: '✓✓', read: '<span style="color:#53bdeb">✓✓</span>', failed: '<span style="color:#d70015">!</span>' }[m.status] || '🕓') : '';
    return `${sep}<div class="bubble ${m.direction} ${m.author === 'human' ? 'human' : ''} ${m.status === 'failed' ? 'failed' : ''}">` +
      `${by ? `<span class="who">${by}</span>` : ''}<span class="tx">${esc(m.text)}</span>${m.error ? `<span class="err">Не отправлено: ${esc(m.error)}</span>` : ''}` +
      `<span class="meta">${fmtTime(m.created_at)} ${ticks}</span></div>`;
  }).join('');
  const thinking = (c.replyPending || c.queued) && !c.bot_paused ? '<div class="typing">бот печатает…</div>' : '';
  const paused = !!c.bot_paused;
  const headKey = [id, paused, c.step, c.scenario, c.bot_hint || ''].join('|');
  if (silent && chat.dataset.key === headKey && msgsEl) {
    const html = (bubbles || '') + thinking;
    if (chat._html !== html) { chat._html = html; msgsEl.innerHTML = html || msgsEl.innerHTML; if (atBottom) msgsEl.scrollTop = msgsEl.scrollHeight; }
    renderCard(c); return;
  }
  const draft = $('#reply')?.value || '', sbxDraft = $('#sbxText')?.value || '';
  chat.dataset.key = headKey; chat._html = (bubbles || '') + thinking;
  chat.innerHTML = `
    <div class="chat-head"><div class="who"><b>${who(c)}</b><small class="muted">+${esc(c.phone)} ${c.company ? '· ' + esc(c.company) : ''}</small></div>
      <span class="spacer"></span>
      <div class="seg pilot" role="group" aria-label="Кто ведёт диалог">
        <button id="pilotBot" class="${paused ? '' : 'on'}" title="Бот отвечает сам">🤖 Ведёт бот</button>
        <button id="pilotMe" class="${paused ? 'on' : ''}" title="Бот молчит, отвечаете вы">🧑‍💼 Веду я</button>
      </div>
    </div>
    ${stepsBar(c)}
    ${c.bot_hint ? `<div class="hint-banner">📝 Подсказка боту ждёт следующего ответа: «${esc(c.bot_hint)}» <button class="link-btn" id="clearHint">убрать</button></div>` : ''}
    <div class="msgs">${bubbles || '<div class="empty" style="margin:auto"><b>Сообщений нет</b>Нажмите «Написать первым» справа</div>'}${thinking}</div>
    <div class="composer">
      <div class="row"><textarea id="reply" rows="1" placeholder="${paused ? 'Ваше сообщение клиенту' : 'Написать клиенту самому (бот встанет на паузу)'}" aria-label="Сообщение">${esc(draft)}</textarea>
      <button class="btn primary" id="sendBtn">Отправить</button></div>
      <div class="row note"><button class="btn small" id="hintBtn">📝 Подсказать боту</button>${!paused ? '<button class="btn small ghost" id="nowBtn">Пусть бот ответит сейчас</button>' : ''}<span class="spacer"></span><span>${c.windowOpen || state.mode.sandbox || state.mode.provider === 'GREEN-API' ? 'Ctrl+Enter — отправить' : 'Клиент не писал больше 24 часов: WhatsApp разрешает только шаблон'}</span></div>
    </div>
    ${state.mode.sandbox ? `<div class="sbx"><div class="row"><input id="sbxText" placeholder="Песочница: напишите как клиент и посмотрите ответ бота" value="${esc(sbxDraft)}"><button class="btn small" id="sbxSend">Как клиент</button></div></div>` : ''}`;
  const m2 = $('.msgs', chat); if (atBottom || !silent) m2.scrollTop = m2.scrollHeight;
  const send = safe(async () => {
    const t = $('#reply').value.trim(); if (!t) return;
    $('#reply').value = ''; await api(`/contacts/${id}/send`, { method: 'POST', body: { text: t } }); if (!paused) toast('Отправлено. Бот в этом диалоге на паузе, вернуть: «Ведёт бот»');
  });
  $('#sendBtn').onclick = send;
  $('#reply').onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); };
  $('#pilotMe').onclick = safe(async () => { if (paused) return; await api('/contacts/' + id, { method: 'PATCH', body: { bot_paused: true } }); toast('Диалог ваш. Бот здесь молчит'); openDialog(id); });
  $('#pilotBot').onclick = safe(async () => { if (!paused) return; await api('/contacts/' + id, { method: 'PATCH', body: { bot_paused: false } }); toast('Бот снова ведёт диалог'); openDialog(id); });
  $('#hintBtn').onclick = () => hintModal(c);
  $('#nowBtn')?.addEventListener('click', safe(async () => { toast('Бот думает…'); await api(`/contacts/${id}/reply-now`, { method: 'POST' }); }));
  $('#clearHint')?.addEventListener('click', safe(async () => { await api(`/contacts/${id}/hint`, { method: 'POST', body: { text: '' } }); openDialog(id); }));
  const sbx = safe(async () => {
    const t = $('#sbxText').value.trim(); if (!t) return; $('#sbxText').value = '';
    await api('/sandbox/inbound', { method: 'POST', body: { phone: c.phone, text: t } });
  });
  $('#sbxSend')?.addEventListener('click', sbx);
  $('#sbxText')?.addEventListener('keydown', e => { if (e.key === 'Enter') sbx(); });
  renderCard(c);
}

function hintModal(c) {
  modal(`<h2>Подсказать боту</h2>
    <p class="muted">Бот выполнит указание в следующем ответе этому клиенту. Клиент подсказку не увидит.</p>
    <div class="row" style="flex-wrap:wrap;gap:6px;margin:8px 0">${['Предложи встречу прямо сейчас', 'Отправь видео, как это выглядит', 'Спроси, кто принимает решение', 'Вежливо заверши диалог'].map(h => `<button class="btn small ghost" data-h="${esc(h)}">${esc(h)}</button>`).join('')}</div>
    <textarea id="ht" style="min-height:110px" placeholder="Например: клиент из ЖК Legenda, предложи дома рядом и встречу у него в офисе">${esc(c.bot_hint || '')}</textarea>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn" id="hSave">Учесть в следующем ответе</button><button class="btn primary" id="hNow">Ответить сейчас</button></div>`, (el, close) => {
    $$('[data-h]', el).forEach(b => b.onclick = () => { $('#ht', el).value = b.dataset.h; });
    const go = now => safe(async () => {
      const text = $('#ht', el).value.trim(); if (!text) return toast('Напишите подсказку', true);
      close(); if (now) toast('Бот думает…');
      await api(`/contacts/${c.id}/hint`, { method: 'POST', body: { text, reply_now: now } });
      if (!now) toast('Бот учтёт это в следующем ответе');
    });
    $('#hSave', el).onclick = go(false); $('#hNow', el).onclick = go(true);
  });
}

function renderCard(c) {
  const el = $('#dCard'); if (!el) return;
  if (el.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;
  const f = c.fields || {};
  const F = { decision_maker: 'Решает', need: 'Задача', pains: 'Боли', timing: 'Сроки', budget: 'Бюджет', locations: 'Точки', audience: 'Аудитория', objections: 'Возражения', contact_of_dm: 'Контакт ЛПР' };
  const meet = c.meetings[0];
  el.innerHTML = `
    ${c.needs_human ? `<div class="alert-banner red" style="margin:0"><div><b>Бот просит помощи</b><br>${esc(c.needs_human_reason || '')}</div></div>` : ''}
    ${meet ? `<div class="alert-banner ${meet.status === 'planned' ? 'blue' : 'amber'}" style="margin:0"><div><b>Встреча: ${esc(meet.when)}</b><br>${esc(meet.manager || 'менеджер не назначен')} · ${meet.format === 'offline' ? 'офлайн' : 'онлайн'}</div></div>` : ''}
    <div><h3>Что бот узнал</h3>${c.summary ? `<p>${esc(c.summary)}</p>` : '<p class="muted">Пока ничего: разговор только начался</p>'}</div>
    <dl class="kv">
      <dt>Компания</dt><dd>${esc(c.company || '—')}</dd><dt>Должность</dt><dd>${esc(c.position || f.position || '—')}</dd>
      ${Object.entries(F).filter(([k]) => f[k]).map(([k, l]) => `<dt>${l}</dt><dd>${esc(f[k])}</dd>`).join('')}
      ${c.kb_used?.length ? `<dt>Опирался на</dt><dd>${c.kb_used.map(esc).join(', ')}</dd>` : ''}
      ${c.lost_reason ? `<dt>Причина</dt><dd>${esc(c.lost_reason)}</dd>` : ''}
      ${c.note ? `<dt>Из базы</dt><dd>${esc(c.note)}</dd>` : ''}
    </dl>
    <label class="field"><span>Этап</span><select id="stageSel">${Object.entries(STAGE_LABEL).map(([k, l]) => `<option value="${k}" ${k === c.stage ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field"><span>Сценарий</span><select id="scSel">${state.scenarios.filter(s => s.status === 'live' || s.key === c.scenario).map(s => `<option value="${s.key}" ${s.key === c.scenario ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    <div class="stack" style="gap:8px">
      ${(!c.messages.length || ['new', 'silent', 'lost', 'nurture'].includes(c.stage)) ? `<button class="btn primary" id="startBtn">Написать первым</button>` : ''}
      <button class="btn danger small ghost" id="delBtn">Удалить контакт</button>
    </div>`;
  $('#stageSel').onchange = safe(async e => { await api('/contacts/' + c.id, { method: 'PATCH', body: { stage: e.target.value } }); toast('Этап изменён'); });
  $('#scSel').onchange = safe(async e => { await api('/contacts/' + c.id, { method: 'PATCH', body: { scenario: e.target.value } }); toast('Сценарий изменён'); });
  $('#startBtn')?.addEventListener('click', () => startModal(c));
  $('#delBtn').onclick = safe(async () => { if (!(await confirmBox('Удалить контакт?', 'Переписка и встречи этого контакта удалятся без возможности восстановления.', 'Удалить', true))) return;
    await api('/contacts/' + c.id, { method: 'DELETE' }); state.dialog.id = null; location.hash = '#/dialogs'; dialogs(); });
}

async function startModal(c) {
  const green = state.mode.provider === 'GREEN-API' || state.mode.sandbox;
  const { settings } = green ? { settings: null } : await api('/settings');
  modal(`<h2>Написать первым</h2><p class="muted">Бот отправит первое сообщение сценария. Когда человек ответит, бот сам поведёт его по шагам до встречи.</p>
    <label class="field"><span>Сценарий</span><select id="sc">${state.scenarios.filter(s => s.status === 'live').map(s => `<option value="${s.key}" ${s.key === (c.messages.length ? c.scenario : state.outboundScenario) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    ${green ? `<label class="field" style="margin-top:10px"><span>Первое сообщение (можно поправить перед отправкой)</span><textarea id="fm" style="min-height:110px"></textarea></label>`
      : `<label class="field" style="margin-top:10px"><span>Шаблон Meta</span><select id="tp">${settings.templates.filter(t => !['meeting_reminder', 'noshow'].includes(t.key)).map(t => `<option value="${t.key}">${esc(t.name)}</option>`).join('')}</select></label>`}
    ${state.mode.greenLimits && !c.last_inbound_at ? '<label class="row" style="margin-top:10px"><input type="checkbox" id="cs" style="width:auto" checked> Человек ждёт нашего сообщения (оставил заявку, знакомый, тест)</label>' : ''}
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="go">Отправить</button></div>`, (el, close) => {
    const fill = () => { if (!green) return; const s = state.scenarios.find(x => x.key === $('#sc', el).value);
      const first = (c.name || '').trim().split(/\s+/)[0];
      $('#fm', el).placeholder = 'Пусто: первое сообщение напишет ИИ по цели сценария';
      $('#fm', el).value = (s?.first_message || '').replace(/\{\s*имя\s*\}/gi, first).replace(/\{\s*компания\s*\}/gi, c.company || 'вашей компании').replace(/(Здравствуйте|Добрый день|Привет),\s*!/g, '$1!'); };
    $('#sc', el).onchange = fill; fill();
    $('#go', el).onclick = safe(async () => {
      const r = await api(`/contacts/${c.id}/start`, { method: 'POST', body: { template: $('#tp', el)?.value, scenario: $('#sc', el).value, consent: !!$('#cs', el)?.checked, text: $('#fm', el)?.value } });
      close(); toast(r.ok ? 'Отправлено' : 'Не отправилось, причина в переписке', !r.ok);
    });
  });
}


// =====================================================================
// СЦЕНАРИИ: цель + инструкции + шаблоны (по желанию). Тест-чат и «Одобрить»
// =====================================================================
const statusChip = s => s.status !== 'live' ? '<span class="chip amber">черновик</span>' : s.hasDraft ? '<span class="chip amber">есть правки</span>' : '<span class="chip green">в работе</span>';

async function scenariosPage(key) {
  const r = await loadScenarios();
  if (key && SCEN[key]) return scenarioEditor(key);
  main.innerHTML = `<div class="page-head"><h1>Сценарии</h1><button class="btn primary" id="newSc">+ Сценарий</button></div>
    <p class="muted page-sub">Бот сам выбирает подходящий сценарий по ситуации</p>
    <div class="grid g3">${r.scenarios.map(s => `<a class="card sc-card" href="#/scenarios/${esc(s.key)}">
        <div class="row"><h2 style="margin:0">${esc(s.name)}</h2><span class="spacer"></span>${statusChip(s)}</div>
        <p class="muted sc-goal">${esc(s.goal || 'Цель не задана')}</p>
      </a>`).join('')}</div>
    <div class="card" style="margin-top:20px"><h2 style="margin:0 0 4px">Возражения</h2><p class="hint" style="margin:0 0 12px">Общие для всех сценариев. Бот берёт смысл ответа и говорит своими словами</p><div id="objBox"></div></div>
    <div class="card" style="margin-top:16px"><h2 style="margin:0 0 4px">Общие файлы</h2><p class="hint" style="margin:0 0 12px">Бот может отправить их в любом сценарии</p><div id="commonAssets"></div></div>`;
  $('#newSc').onclick = () => newScenarioModal(r.scenarios);
  objectionsEditor($('#objBox'));
  assetsBox($('#commonAssets'), '_common');
}

function newScenarioModal(list) {
  modal(`<h2>Новый сценарий</h2>
    <label class="field"><span>Название</span><input id="nsName" placeholder="Рестораны, гипотеза А"></label>
    <label class="field" style="margin-top:12px"><span>Основа</span><select id="nsCopy"><option value="">С нуля</option>${list.map(s => `<option value="${s.key}">Копия «${esc(s.name)}»</option>`).join('')}</select></label>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="nsGo">Создать</button></div>`, (el, close) => {
    $('#nsName', el).focus();
    $('#nsGo', el).onclick = safe(async () => {
      const s = await api('/scenarios', { method: 'POST', body: { name: $('#nsName', el).value || undefined, copy_from: $('#nsCopy', el).value || undefined } });
      close(); location.hash = '#/scenarios/' + s.key;
    });
  });
}

const ATTACH_KINDS = [['link', '🔗', 'Ссылка', ''], ['file', '📄', 'Файл', '.pdf,.docx,.xlsx,.pptx,.txt,.csv,.zip'], ['video', '🎬', 'Видео', 'video/*'], ['image', '🖼', 'Картинка', 'image/*'], ['audio', '🎵', 'Аудио', 'audio/*,.ogg,.opus,.m4a']];
const MAX_TPL = 10;

async function scenarioEditor(key) {
  const s = await api('/scenarios/' + key);
  const d = { name: s.name, goal: s.goal || '', instructions: s.instructions || '', tpl_on: !!s.tpl_on, templates: structuredClone(s.templates || []) };
  let unsaved = false, autosave;
  const saveDraft = async () => {
    clearTimeout(autosave); if (!unsaved) return;
    await api('/scenarios/' + key, { method: 'PUT', body: d });
    unsaved = false; s.hasDraft = true; if ($('#scDirty')) { $('#scDirty').textContent = 'сохранено'; $('#scStatus').innerHTML = statusChip(s); approveBtn(); }
  };
  const approveBtn = () => { const b = $('#scApprove'); if (!b) return; const pending = s.status !== 'live' || s.hasDraft || unsaved; b.disabled = !pending; b.textContent = pending ? 'Одобрить' : '✓ В работе'; };
  // правки не теряются: сохраняем при уходе со страницы
  const flush = () => { if (unsaved) saveDraft().catch(() => {}); };
  window.addEventListener('hashchange', flush, { once: true });
  window.onbeforeunload = () => { if (unsaved) { flush(); return 'Правки ещё сохраняются'; } };
  const dirty = () => { unsaved = true; $('#scDirty').textContent = '…'; approveBtn(); clearTimeout(autosave); autosave = setTimeout(safe(saveDraft), 1000); };

  main.innerHTML = `<div class="ed-top">
      <a href="#/scenarios" class="muted">← Сценарии</a>
      <div class="row" style="margin-top:4px;gap:10px;flex-wrap:wrap"><input id="scName" class="title-input big" value="${esc(d.name)}" placeholder="Название сценария" aria-label="Название">
        <span id="scStatus">${statusChip(s)}</span><span class="hint" id="scDirty"></span><span class="spacer"></span>
        <details class="more"><summary class="btn ghost small" aria-label="Ещё">⋯</summary><div class="more-menu">
          <button class="btn ghost small" id="scHist">История версий</button>
          ${s.hasDraft && s.status === 'live' ? '<button class="btn ghost small" id="scDiscard">Отменить правки</button>' : ''}
          ${s.key !== 'sales' ? '<button class="btn ghost small danger" id="scDel">Удалить</button>' : ''}</div></details>
        <button class="btn primary" id="scApprove"></button></div>
    </div>
    <div class="ed-grid">
      <div class="stack">
        <section class="card ed-card"><h2><span class="ed-n">1</span>Цель</h2>
          <textarea id="scGoal" rows="2" placeholder="Записать владельца бизнеса на встречу с менеджером">${esc(d.goal)}</textarea></section>
        <section class="card ed-card"><h2><span class="ed-n">2</span>Инструкции</h2>
          <textarea id="scInstr" rows="12" placeholder="Как прийти к цели: что узнать у клиента, на что делать акцент, нюансы, тон">${esc(d.instructions)}</textarea></section>
        <section class="card ed-card"><div class="row"><h2 style="margin:0"><span class="ed-n">3</span>Шаблоны сообщений</h2><span class="spacer"></span>
          <label class="switch" title="Включить шаблоны"><input type="checkbox" id="tplOn" ${d.tpl_on ? 'checked' : ''}><span></span></label></div>
          <div id="tplBox"></div></section>
      </div>
      <div class="ed-side"><div class="card test-card" id="testBox"></div></div>
    </div>`;

  const drawTpl = () => {
    const box = $('#tplBox');
    if (!d.tpl_on) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="tpls">${d.templates.map((t, i) => `<div class="tpl">
        <span class="tpl-n">${i + 1}</span>
        <div class="tpl-body"><textarea data-tt="${i}" rows="2" placeholder="${i ? 'Текст сообщения' : 'Первое сообщение'}">${esc(t.text || '')}</textarea>
          <div class="tpl-att">${t.attach ? `<span class="att-chip">${ATTACH_KINDS.find(k => k[0] === t.attach.kind)?.[1] || '📎'} ${t.attach.kind === 'link' ? `<a href="${esc(t.attach.url)}" target="_blank" rel="noopener">${esc(t.attach.url)}</a>` : esc(t.attach.name || t.attach.file.split('/').pop())}<button class="x" data-ax="${i}" aria-label="Убрать вложение">✕</button></span>`
            : `<details class="att-pick"><summary class="btn ghost small">📎</summary><div class="att-menu">${ATTACH_KINDS.map(([k, ic, l]) => `<button class="btn ghost small" data-ak="${k}" data-ai="${i}">${ic} ${l}</button>`).join('')}</div></details>`}</div></div>
        <button class="btn small ghost" data-trm="${i}" aria-label="Удалить">✕</button></div>`).join('')}</div>
      ${d.templates.length < MAX_TPL ? '<button class="btn small" id="addTpl">+ Сообщение</button>' : ''}`;
    $$('[data-tt]', box).forEach(x => x.oninput = () => { d.templates[+x.dataset.tt].text = x.value; dirty(); });
    $$('[data-trm]', box).forEach(b => b.onclick = () => { d.templates.splice(+b.dataset.trm, 1); drawTpl(); dirty(); });
    $$('[data-ax]', box).forEach(b => b.onclick = () => { delete d.templates[+b.dataset.ax].attach; drawTpl(); dirty(); });
    $$('[data-ak]', box).forEach(b => b.onclick = () => attach(+b.dataset.ai, b.dataset.ak));
    $('#addTpl', box)?.addEventListener('click', () => { d.templates.push({ text: '' }); drawTpl(); $(`[data-tt="${d.templates.length - 1}"]`).focus(); });
  };
  const attach = (i, kind) => {
    if (kind === 'link') {
      return modal(`<h2>Ссылка</h2><input id="lnk" placeholder="https://"><div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="lnkOk">Добавить</button></div>`, (el, close) => {
        $('#lnk', el).focus();
        const ok = () => { let url = $('#lnk', el).value.trim(); if (!url) return; if (!/^https?:\/\//i.test(url)) url = 'https://' + url; d.templates[i].attach = { kind: 'link', url }; close(); drawTpl(); dirty(); };
        $('#lnkOk', el).onclick = ok; $('#lnk', el).onkeydown = e => { if (e.key === 'Enter') ok(); };
      });
    }
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = ATTACH_KINDS.find(k => k[0] === kind)[3];
    inp.onchange = safe(async () => {
      const f = inp.files[0]; if (!f) return;
      if (f.size > 60 * 1048576) return toast('Файл больше 60 МБ', true);
      toast('Загружаю…');
      const r = await api(`/scenarios/${key}/files`, { method: 'POST', body: { file_name: f.name, data: await fileToBase64(f), note: '__tpl' } });
      d.templates[i].attach = { kind, file: r.file, name: f.name, id: r.id }; drawTpl(); dirty();
    });
    inp.click();
  };

  $('#scName').oninput = e => { d.name = e.target.value; dirty(); };
  $('#scGoal').oninput = e => { d.goal = e.target.value; e.target.classList.toggle('invalid', false); dirty(); };
  $('#scInstr').oninput = e => { d.instructions = e.target.value; dirty(); };
  $('#tplOn').onchange = e => { d.tpl_on = e.target.checked; if (d.tpl_on && !d.templates.length) d.templates.push({ text: '' }); drawTpl(); dirty(); };
  drawTpl(); approveBtn();
  testChat($('#testBox'), key, saveDraft);

  $('#scApprove').onclick = safe(async () => {
    if (!d.goal.trim()) { $('#scGoal').classList.add('invalid'); $('#scGoal').focus(); return toast('Напишите цель сценария', true); }
    if (d.tpl_on && !d.templates.some(t => (t.text || '').trim() || t.attach)) { $('[data-tt="0"]')?.focus(); return toast('Шаблоны включены, но пустые: напишите сообщение или выключите шаблоны', true); }
    unsaved = true; await saveDraft();
    await api(`/scenarios/${key}/approve`, { method: 'POST' }); toast('Сценарий в работе'); scenarioEditor(key);
  });
  $('#scDiscard')?.addEventListener('click', safe(async () => { if (!(await confirmBox('Отменить правки?', 'Останется версия, которая сейчас в работе.', 'Отменить правки', true))) return; await api(`/scenarios/${key}/discard`, { method: 'POST' }); scenarioEditor(key); }));
  $('#scDel')?.addEventListener('click', safe(async () => { if (!(await confirmBox('Удалить сценарий?', 'Его диалоги перейдут на «Продажа рекламы».', 'Удалить', true))) return; await api('/scenarios/' + key, { method: 'DELETE' }); location.hash = '#/scenarios'; }));
  $('#scHist').onclick = () => modal(`<h2>История версий</h2>
    ${s.history.length ? s.history.map(h => `<div class="list-item"><div><b>${esc(h.name)}</b><br><small class="muted">до ${esc(new Date(h.created_at).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' }))}</small></div><span class="spacer"></span><button class="btn small" data-rest="${h.id}">Вернуть</button></div>`).join('') : '<div class="empty">Пока пусто</div>'}
    <div class="modal-actions"><button class="btn" data-close>Закрыть</button></div>`, (el, close) => {
    $$('[data-rest]', el).forEach(b => b.onclick = safe(async () => { await api(`/scenarios/${key}/restore`, { method: 'POST', body: { history_id: +b.dataset.rest } }); close(); toast('Загружено в черновик'); scenarioEditor(key); }));
  });
}

// ---------- материалы: плитки с превью, «когда отправлять», загрузка перетаскиванием ----------
const KIND_ICON = { image: '🖼', video: '🎬', document: '📄' };
async function assetsBox(box, key) {
  const files = await api(`/scenarios/${key}/files`);
  box.innerHTML = `<div class="assets">${files.map(f => `<div class="asset">
      <div class="thumb">${f.kind === 'image' ? `<img src="/api/media-file?f=${encodeURIComponent(f.file)}" alt="" loading="lazy">` : f.kind === 'video' ? `<video src="/api/media-file?f=${encodeURIComponent(f.file)}#t=0.5" muted preload="metadata"></video><span class="play">▶</span>` : `<span class="big-ic">${KIND_ICON.document}</span><small>${esc(f.file.split('.').pop().toUpperCase())}</small>`}</div>
      <b class="a-title" title="${esc(f.file)}">${esc(f.title || f.file)}</b>
      ${f.legacy ? `<small class="muted">${esc(f.note)}</small>` : `<textarea class="a-note" data-an="${f.id}" rows="2" placeholder="Когда отправлять? Например: когда спросят, как это выглядит">${esc(f.note || '')}</textarea>
      <div class="row"><small class="muted">${f.size ? (f.size / 1048576).toFixed(1) + ' МБ' : ''}${f.doc_id ? ' · бот читает текст' : ''}</small><span class="spacer"></span><button class="btn small ghost danger" data-adel="${f.id}" title="Удалить">✕</button></div>`}
    </div>`).join('')}
    <label class="asset add" tabindex="0"><input type="file" multiple hidden accept="image/*,video/*,.pdf,.docx,.xlsx,.pptx,.txt,.md"><span class="big-ic">＋</span><b>Добавить</b><small>или перетащите файлы сюда</small></label></div>`;
  const up = safe(async list => {
    for (const f of list) {
      if (f.size > 60 * 1048576) { toast(`${f.name}: больше 60 МБ, сожмите`, true); continue; }
      toast('Загружаю ' + f.name + '…');
      const r = await api(`/scenarios/${key}/files`, { method: 'POST', body: { file_name: f.name, data: await fileToBase64(f) } });
      if (/\.pdf$/i.test(f.name) && !r.doc_id) { try { const text = await pdfText(f); const doc = await api('/docs/upload', { method: 'POST', body: { file_name: f.name, text, scenario: key === '_common' ? null : key } }); await api('/scenario-files/' + r.id, { method: 'PATCH', body: { doc_id: doc.id } }); r.doc_id = doc.id; } catch { /* без текста: файл всё равно отправляется */ } }
    }
    assetsBox(box, key);
  });
  $('input[type=file]', box).onchange = e => up([...e.target.files]);
  box.ondragover = e => { e.preventDefault(); box.classList.add('drag'); };
  box.ondragleave = () => box.classList.remove('drag');
  box.ondrop = e => { e.preventDefault(); box.classList.remove('drag'); up([...e.dataTransfer.files]); };
  $$('[data-an]', box).forEach(t => t.onchange = safe(async () => { await api('/scenario-files/' + t.dataset.an, { method: 'PATCH', body: { note: t.value } }); toast('Сохранено'); }));
  $$('[data-adel]', box).forEach(b => b.onclick = safe(async () => { if (!(await confirmBox('Удалить файл?', 'Бот больше не сможет его отправлять.', 'Удалить', true))) return; await api('/scenario-files/' + b.dataset.adel, { method: 'DELETE' }); assetsBox(box, key); }));
}

async function objectionsEditor(box) {
  const { settings } = await api('/settings');
  let list = structuredClone(settings.objections);
  let timer;
  const save = () => { clearTimeout(timer); timer = setTimeout(safe(async () => { await api('/settings', { method: 'PUT', body: { objections: list.filter(o => o.q.trim() && o.a.trim()) } }); }), 800); };
  const draw = () => {
    box.innerHTML = `${list.map((o, i) => `<div class="obj"><textarea data-q="${i}" rows="2" aria-label="Возражение" placeholder="Клиент говорит: «дорого»">${esc(o.q)}</textarea><textarea data-a="${i}" rows="2" aria-label="Ответ" placeholder="Как бот отвечает">${esc(o.a)}</textarea><button class="btn small ghost" data-rm="${i}" aria-label="Удалить">✕</button></div>`).join('')}
      <button class="btn small" id="addObj">+ Возражение</button>`;
    $$('[data-q]', box).forEach(t => t.oninput = () => { list[+t.dataset.q].q = t.value; save(); });
    $$('[data-a]', box).forEach(t => t.oninput = () => { list[+t.dataset.a].a = t.value; save(); });
    $$('[data-rm]', box).forEach(b => b.onclick = safe(async () => { const o = list[+b.dataset.rm]; if ((o.q + o.a).trim() && !(await confirmBox('Удалить возражение?', '', 'Удалить', true))) return; list.splice(+b.dataset.rm, 1); draw(); save(); }));
    $('#addObj', box).onclick = () => { list.push({ q: '', a: '' }); draw(); $(`[data-q="${list.length - 1}"]`, box).focus(); };
  };
  draw();
}

// =====================================================================
// БАЗА ЗНАНИЙ: документы, на которые опирается бот
// =====================================================================
const MODE = { always: ['Всегда помнит', 'green', 'Бот держит документ в голове целиком. Для главного: компания, цены, оффер'], search: ['По вопросу', 'blue', 'Бот находит нужный кусок, когда клиент спрашивает об этом. Для больших документов: FAQ, кейсы, адреса, презентации'], off: ['Выключен', '', 'Бот документ не использует'] };
const KIND = { knowledge: 'Знания', script: 'Скрипт', faq: 'Вопросы и ответы' };
async function kbPage(id) {
  if (!state.scenarios.length) await loadScenarios();
  if (id) return docEditor(id === 'new' ? null : Number(id));
  const docs = await api('/docs');
  main.innerHTML = `<div class="page-head"><div><h1>База знаний</h1><p>Всё, что бот знает о компании. Когда клиент спрашивает не по сценарию, бот отвечает только по этим документам</p></div>
    <div class="row"><label class="btn" for="upFile">Загрузить файл</label><input type="file" id="upFile" hidden multiple accept=".docx,.pdf,.txt,.md,.csv,.html,.htm"><a class="btn primary" href="#/kb/new">+ Новый документ</a></div></div>
    <div class="drop-zone" id="dz">Перетащите сюда файлы Word, PDF или текст: презентацию, прайс, скрипт, ответы на вопросы</div>
    <div class="card"><table><thead><tr><th>Документ</th><th>Как бот использует</th><th>Для сценария</th><th>Размер</th><th>Изменён</th></tr></thead><tbody>
      ${docs.map(d => `<tr class="click" data-id="${d.id}"><td><b>${esc(d.title)}</b> <span class="chip">${KIND[d.kind] || d.kind}</span><br><small class="muted">${esc(d.preview.replace(/\s+/g, ' ').slice(0, 140))}…</small></td>
        <td><span class="chip ${MODE[d.mode][1]}">${MODE[d.mode][0]}</span></td><td>${d.scenario ? esc(SCEN[d.scenario] || d.scenario) : 'все'}</td>
        <td>${d.size > 1000 ? Math.round(d.size / 1000) + ' тыс. зн.' : d.size + ' зн.'}</td><td>${ago(d.updated_at)}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">Документов нет</div></td></tr>'}
    </tbody></table></div>
    <div class="card" style="margin-top:16px"><h2>Проверить базу</h2><p class="hint">Напишите вопрос как клиент: увидите, какие куски документов бот подтянет для ответа</p>
      <div class="row"><input id="tq" placeholder="Например: какие ЖК есть в Медеуском районе?"><button class="btn" id="tBtn">Проверить</button></div><div id="tRes" style="margin-top:10px"></div></div>`;
  $$('tr[data-id]', main).forEach(tr => tr.onclick = () => location.hash = '#/kb/' + tr.dataset.id);
  const up = safe(async files => { for (const f of files) { toast('Загружаю ' + f.name + '…'); const d = await uploadDoc(f); toast(`«${d.title}» добавлен: ${Math.round(d.content.length / 1000)} тыс. знаков`); } kbPage(); });
  $('#upFile').onchange = e => up([...e.target.files]);
  const dz = $('#dz');
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('on'); }; dz.ondragleave = () => dz.classList.remove('on');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('on'); up([...e.dataTransfer.files]); };
  $('#tBtn').onclick = safe(async () => { const r = await api('/docs/test', { method: 'POST', body: { q: $('#tq').value } });
    $('#tRes').innerHTML = r.found ? `<p class="hint">Найдено в: ${r.used.map(esc).join(', ')}</p><pre class="kb-found">${esc(r.found)}</pre>` : '<p class="muted">В документах «по вопросу» ничего не нашлось. Бот ответит по документам «всегда помнит» или скажет, что уточнит у менеджера</p>'; });
  $('#tq').onkeydown = e => { if (e.key === 'Enter') $('#tBtn').click(); };
}
async function fileToBase64(f) { const buf = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(s); }
async function pdfText(f) {
  if (!window.pdfjsLib) await new Promise((ok, fail) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js'; s.onload = ok; s.onerror = () => fail(new Error('Не удалось загрузить читалку PDF (нужен интернет)')); document.head.append(s); });
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise; let out = '';
  for (let p = 1; p <= pdf.numPages; p++) { const tc = await (await pdf.getPage(p)).getTextContent(); out += tc.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('') + '\n\n'; }
  if (!out.trim()) throw new Error('В PDF нет текста (скан). Скопируйте текст вручную');
  return out;
}
async function uploadDoc(f, extra = {}) {
  const body = { file_name: f.name, ...extra };
  if (/\.pdf$/i.test(f.name)) body.text = await pdfText(f); else body.data = await fileToBase64(f);
  if (/скрипт|script/i.test(f.name) && !extra.kind) body.kind = 'script';
  return api('/docs/upload', { method: 'POST', body });
}
async function docEditor(id) {
  const d = id ? await api('/docs/' + id) : { title: '', kind: 'knowledge', mode: 'search', scenario: null, content: '' };
  main.innerHTML = `<div class="page-head"><div><a href="#/kb" class="muted">← База знаний</a><h1><input id="dTitle" class="title-input" value="${esc(d.title)}" placeholder="Название документа"></h1>
    ${d.file_name ? `<small class="muted">из файла ${esc(d.file_name)}</small>` : ''}</div>
    <div class="row"><span class="hint" id="dDirty"></span>${id ? '<label class="btn ghost" for="repl">Заменить файлом</label><input type="file" id="repl" hidden accept=".docx,.pdf,.txt,.md,.csv,.html">' : ''}<button class="btn primary" id="dSave">Сохранить</button></div></div>
    <div class="grid g3" style="margin-bottom:12px">
      <label class="field"><span>Как бот использует</span><select id="dMode">${Object.entries(MODE).map(([k, v]) => `<option value="${k}" ${k === d.mode ? 'selected' : ''}>${v[0]}</option>`).join('')}</select><span class="hint" id="modeHint">${MODE[d.mode][2]}</span></label>
      <label class="field"><span>Тип</span><select id="dKind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${k === d.kind ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="field"><span>Для какого сценария</span><select id="dSc"><option value="">Для всех</option>${state.scenarios.map(s => `<option value="${s.key}" ${s.key === d.scenario ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    </div>
    <div class="card"><textarea id="dText" class="doc-text" placeholder="Текст документа. Разделяйте темы пустой строкой: так бот точнее находит нужное">${esc(d.content)}</textarea>
      <p class="hint"><span id="dLen">${d.content.length}</span> знаков. Пишите только правду: бот не выдумывает и опирается на этот текст дословно</p>
      ${id ? '<button class="btn small ghost danger" id="dDel">Удалить документ</button>' : ''}</div>`;
  const dirty = () => { $('#dDirty').textContent = 'не сохранено'; $('#dLen').textContent = $('#dText').value.length; };
  ['dTitle', 'dText'].forEach(i => $('#' + i).oninput = dirty);
  $('#dMode').onchange = e => { $('#modeHint').textContent = MODE[e.target.value][2]; dirty(); };
  const body = () => ({ title: $('#dTitle').value, mode: $('#dMode').value, kind: $('#dKind').value, scenario: $('#dSc').value || null, content: $('#dText').value });
  $('#dSave').onclick = safe(async () => { const r = await api(id ? '/docs/' + id : '/docs', { method: id ? 'PUT' : 'POST', body: body() }); toast('Сохранено. Бот использует новую версию со следующего ответа'); if (!id) location.hash = '#/kb/' + r.id; else $('#dDirty').textContent = ''; });
  $('#dDel')?.addEventListener('click', safe(async () => { if (!(await confirmBox('Удалить документ?', 'Бот перестанет на него опираться.', 'Удалить', true))) return; await api('/docs/' + id, { method: 'DELETE' }); location.hash = '#/kb'; }));
  $('#repl')?.addEventListener('change', safe(async e => { const f = e.target.files[0]; if (!f) return; const b = body(); await uploadDoc(f, { id, title: b.title, mode: b.mode, kind: b.kind, scenario: b.scenario }); toast('Текст заменён'); docEditor(id); }));
}

// =====================================================================
// РАССЫЛКА: базы и кампании в одном месте
// =====================================================================
async function mailing(arg) {
  await loadScenarios();
  const [rows, ls, st] = await Promise.all([api('/campaigns'), api('/lists'), api('/settings')]);
  state.greenFollowups = !!st.settings.schedule.green_followups;
  const green = state.mode.greenLimits;
  main.innerHTML = `<div class="page-head"><div><h1>Рассылка</h1><p>Бот пишет первым по базе: первое сообщение сценария, потом ведёт тех, кто ответил, до встречи</p></div>
    <div class="row"><button class="btn" id="upBtn">1. Загрузить базу</button><button class="btn primary" id="ncBtn">2. Запустить рассылку</button></div></div>
    ${green ? `<div class="alert-banner amber"><div><b>Рассылка идёт с вашего номера через GREEN-API.</b> За жалобы на спам WhatsApp может заблокировать номер. Бот пишет не чаще раза в минуту, не больше лимита в день и сам ставит паузу при признаках блокировки. Начните с 20–30 контактов в день.
      <label class="row" style="margin-top:8px"><input type="checkbox" id="gf" style="width:auto" ${state.greenFollowups ? 'checked' : ''}> Дожимы молчащим (повторные сообщения тем, кто не ответил). Повышает риск блокировки</label></div></div>` : ''}
    <h2 class="sec">Рассылки</h2>
    <div class="stack">${rows.length ? rows.map(k => `<div class="card"><div class="row"><h2 style="margin:0">${esc(k.name)}</h2>
        <span class="chip ${k.status === 'running' ? 'green' : k.status === 'paused' ? 'amber' : ''}">${{ running: 'Идёт', paused: 'Пауза', draft: 'Черновик', done: 'Завершена' }[k.status]}</span>
        <a class="chip blue" href="#/scenarios/${esc(k.scenario)}">${esc(SCEN[k.scenario] || k.scenario)}</a><span class="spacer"></span>
        ${k.status === 'running' ? `<button class="btn small" data-act="paused" data-id="${k.id}">Пауза</button>` : k.status !== 'done' ? `<button class="btn small primary" data-act="running" data-id="${k.id}">Запустить</button>` : ''}
        <button class="btn small ghost danger" data-del="${k.id}">Удалить</button></div>
        <p class="muted" style="margin-top:6px">База «${esc(k.list_name || 'удалена')}» · до ${k.daily_limit} новых в день</p>
        <div class="grid g4" style="margin-top:10px">${kpi('Написали', k.touched, `осталось ${k.queue}`)}${kpi('Ответили', k.replied, pct(k.replied, k.touched))}${kpi('Встречи', k.meetings, pct(k.meetings, k.touched))}${kpi('Просили не писать', k.optout, pct(k.optout, k.touched))}</div></div>`).join('')
      : '<div class="card empty"><b>Рассылок пока нет</b>Загрузите базу, затем нажмите «Запустить рассылку»</div>'}</div>
    <h2 class="sec">Базы контактов</h2>
    <div class="card">${ls.length ? `<table><thead><tr><th>База</th><th>Всего</th><th>Ещё не писали</th><th>В диалоге</th><th>Встречи</th><th></th></tr></thead><tbody>
      ${ls.map(l => `<tr><td><b>${esc(l.name)}</b><br><small class="muted">${l.source === 'revive' ? 'реанимация · ' : ''}${esc(l.created_at.slice(0, 10))}</small></td><td>${l.total}</td><td>${l.fresh || 0}</td><td>${l.talking || 0}</td><td>${l.meetings || 0}</td>
        <td class="row"><button class="btn small" data-run="${l.id}">Запустить</button><button class="btn small ghost danger" data-dl="${l.id}">Удалить</button></td></tr>`).join('')}</tbody></table>`
      : '<div class="empty"><b>Баз нет</b>Подойдёт файл CSV или копия столбцов из Excel и Google Таблиц: телефон, имя, компания</div>'}
      <details style="margin-top:12px"><summary>Реанимация: собрать базу из тех, кто не ответил или отказал</summary>
        <div class="row" style="margin-top:8px;flex-wrap:wrap"><label class="row"><input type="checkbox" value="silent" checked style="width:auto"> Не ответили</label><label class="row"><input type="checkbox" value="nurture" checked style="width:auto"> Вернуться позже</label><label class="row"><input type="checkbox" value="lost" style="width:auto"> Отказали</label>
        <label class="row">не трогали <input type="number" id="rvDays" value="45" min="0" style="width:70px"> дней</label><button class="btn small" id="rvBtn">Собрать</button></div></details></div>`;
  $('#upBtn').onclick = uploadModal;
  $('#ncBtn').onclick = () => newCampaign(ls, st);
  $('#gf')?.addEventListener('change', safe(async e => { await api('/settings', { method: 'PUT', body: { schedule: { ...st.settings.schedule, green_followups: e.target.checked } } }); state.greenFollowups = e.target.checked; toast(e.target.checked ? 'Дожимы включены' : 'Дожимы выключены'); }));
  $$('[data-run]', main).forEach(b => b.onclick = () => newCampaign(ls, st, +b.dataset.run));
  $$('[data-act]', main).forEach(b => b.onclick = safe(async () => {
    if (b.dataset.act === 'running' && !(await confirmBox('Запустить рассылку?', 'Бот начнёт писать первым по этой базе в рабочие часы, соблюдая лимит в день.', 'Запустить'))) return;
    await api('/campaigns/' + b.dataset.id, { method: 'PATCH', body: { status: b.dataset.act } }); mailing();
  }));
  $$('[data-del]', main).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Удалить рассылку?', 'Начатые диалоги сохранятся.', 'Удалить', true)) { await api('/campaigns/' + b.dataset.del, { method: 'DELETE' }); mailing(); } }));
  $$('[data-dl]', main).forEach(b => b.onclick = safe(async () => {
    if (!(await confirmBox('Удалить базу?', 'Удалятся только контакты, которым ещё не писали. Диалоги и встречи останутся.', 'Удалить', true))) return;
    await api('/lists/' + b.dataset.dl, { method: 'DELETE' }); mailing();
  }));
  $('#rvBtn')?.addEventListener('click', safe(async () => {
    const stages = $$('details input[type=checkbox]:checked', main).map(i => i.value);
    const r = await api('/lists/revive', { method: 'POST', body: { stages, older_than_days: +$('#rvDays').value } });
    toast(r.moved ? `В базу реанимации попало ${r.moved} контактов` : 'Подходящих контактов нет'); mailing();
  }));
  if (arg?.startsWith('new-')) newCampaign(ls, st, +arg.slice(4));
}
function newCampaign(ls, st, listId) {
  if (!ls.length) { toast('Сначала загрузите базу', true); return uploadModal(); }
  const official = !state.mode.sandbox && state.mode.provider !== 'GREEN-API';
  modal(`<h2>Запустить рассылку</h2>
    <div class="grid g2">
      <label class="field"><span>База</span><select id="cl">${ls.map(l => `<option value="${l.id}" ${l.id === listId ? 'selected' : ''}>${esc(l.name)} (${l.fresh || 0} новых)</option>`).join('')}</select></label>
      <label class="field"><span>Сценарий</span><select id="cs">${state.scenarios.filter(s => s.status === 'live').map(s => `<option value="${s.key}" ${s.key === state.outboundScenario ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Новых контактов в день</span><input type="number" id="cd" value="${state.mode.greenLimits ? 25 : 40}" min="1" max="1000"></label>
      <label class="field"><span>Название (необязательно)</span><input id="cn" placeholder="Автодилеры, декабрь"></label>
    </div>
    <h3 style="margin-top:14px">Первое сообщение</h3><div id="cPrev" class="wa-preview"></div>
    <p class="hint">Поправить текст и дожимы: «Сценарии»${official ? '. Через официальный API уходят одобренные Meta шаблоны из «Настройки → Шаблоны Meta»' : ''}</p>
    <p class="form-error" id="ce"></p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn" id="saveDraft">Сохранить черновиком</button><button class="btn primary" id="saveRun">Запустить</button></div>`, (el, close) => {
    const prev = safe(async () => { const p = await api(`/scenarios/${$('#cs', el).value}/preview`, { method: 'POST', body: {} });
      $('#cPrev', el).innerHTML = `<div class="bubble out"><span class="tx">${esc(p.first || '—')}</span></div>` + (p.followups.length ? `<p class="hint">+ дожимов: ${p.followups.length} (через ${p.followups.map(f => f.day).join(', ')} дн.)</p>` : ''); });
    $('#cs', el).onchange = prev; prev();
    const save = start => async () => {
      try {
        const sc = $('#cs', el).value;
        await api('/campaigns', { method: 'POST', body: { name: $('#cn', el).value || (SCEN[sc] + ' · ' + new Date().toLocaleDateString('ru-RU')), list_id: +$('#cl', el).value, scenario: sc, daily_limit: +$('#cd', el).value, start } });
        close(); toast(start ? 'Рассылка запущена' : 'Черновик сохранён'); location.hash = '#/mailing'; mailing();
      } catch (e) { $('#ce', el).textContent = e.message; }
    };
    $('#saveDraft', el).onclick = save(false); $('#saveRun', el).onclick = save(true);
  });
}

// =====================================================================
// НАСТРОЙКИ
// =====================================================================
const SETTINGS_TABS = [
  ['leads', 'Поиск клиентов'], ['bot', 'Бот'], ['style', 'Стиль переписки'], ['rules', 'Жёсткие правила'], ['schedule', 'Расписание'], ['meetings', 'Встречи'],
  ['team', 'Менеджеры и подключения'], ['templates', 'Шаблоны Meta'], ['brain', 'Модель ИИ'],
];
async function settingsPage(tab) {
  if (tab) state.settingsTab = tab;
  const key = SETTINGS_TABS.some(t => t[0] === state.settingsTab) ? state.settingsTab : 'bot';
  main.innerHTML = `<div class="page-head"><div><h1>Настройки</h1><p>Меняются редко. Скрипт продаж — в «Сценариях», факты о компании — в «Базе знаний»</p></div></div>
    <div class="settings"><div class="s-nav">${SETTINGS_TABS.map(([k, t]) => `<button data-k="${k}" class="${k === key ? 'on' : ''}">${t}</button>`).join('')}</div><div class="card" id="sBox"></div></div>`;
  $$('.s-nav button', main).forEach(b => b.onclick = () => { history.replaceState(null, '', '#/settings/' + b.dataset.k); settingsPage(b.dataset.k); });
  const box = $('#sBox');
  if (key === 'team') return team(box);
  if (key === 'leads') return leadsSettings(box);
  const { settings } = await api('/settings');
  const save = async patch => { await api('/settings', { method: 'PUT', body: patch }); toast('Сохранено'); };
  const textTab = (skey, title, desc, h = 360) => {
    box.innerHTML = `<h2>${title}</h2><p class="muted">${desc}</p><textarea id="tx" style="min-height:${h}px;margin-top:10px">${esc(settings[skey])}</textarea>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="sv">Сохранить</button><button class="btn ghost" id="rs">Вернуть стандартный текст</button></div>`;
    $('#sv').onclick = safe(() => save({ [skey]: $('#tx').value }));
    $('#rs').onclick = safe(async () => { if (!(await confirmBox('Вернуть стандартный текст?', 'Ваши правки пропадут.', 'Вернуть', true))) return; await api('/settings/reset', { method: 'POST', body: { key: skey } }); settingsPage(); });
  };
  if (key === 'bot') {
    await loadScenarios();
    box.innerHTML = `<h2>Бот</h2>
      <label class="field"><span>Имя бота в переписке</span><input id="bn" value="${esc(settings.bot_name)}"><span class="hint">На прямой вопрос бот честно говорит, что он ИИ-ассистент</span></label>
      <label class="field" style="margin-top:12px"><span>Указания владельца: временные акценты</span><textarea id="ex" style="min-height:140px" placeholder="Например: в декабре акцент на новые ЖК в Медеуском районе; не предлагать встречи 31 декабря">${esc(settings.extra_instructions)}</textarea><span class="hint">Действуют во всех сценариях, пока не сотрёте</span></label>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="sv">Сохранить</button></div>`;
    $('#sv').onclick = safe(() => save({ bot_name: $('#bn').value.trim() || 'Асхат', extra_instructions: $('#ex').value }));
  } else if (key === 'style') textTab('humanizer', 'Стиль переписки', 'Как писать, чтобы переписка читалась естественно');
  else if (key === 'rules') textTab('rules', 'Жёсткие правила', 'Что бот не делает никогда. Действует поверх любого сценария');
  else if (key === 'templates') {
    const val = settings.templates;
    box.innerHTML = `<h2>Шаблоны Meta</h2><p class="muted">Нужны только для официального WhatsApp Business API. Через GREEN-API бот пишет текстом из «Сценариев»</p>` +
      val.map((t, i) => `<div class="tpl"><div class="row"><b>${esc(t.key)}</b><span class="spacer"></span><span class="hint">${t.params.map((p, j) => `{{${j + 1}}} = ${{ name: 'имя', company: 'компания', when: 'дата встречи' }[p] || p}`).join(', ')}</span></div>
      <div class="grid g2" style="margin-top:8px"><label class="field"><span>Название в Meta</span><input data-tn="${i}" value="${esc(t.name)}"></label><label class="field"><span>Язык</span><input data-tl="${i}" value="${esc(t.lang)}"></label></div>
      <label class="field" style="margin-top:8px"><span>Текст</span><textarea data-tt="${i}" style="min-height:70px">${esc(t.text)}</textarea></label></div>`).join('') + '<button class="btn primary" id="sv">Сохранить</button>';
    $('#sv').onclick = safe(() => save({ templates: val.map((t, i) => ({ ...t, name: $(`[data-tn="${i}"]`).value.trim(), lang: $(`[data-tl="${i}"]`).value.trim(), text: $(`[data-tt="${i}"]`).value })) }));
  } else {
    const LABELS = {
      send_days: ['Дни рассылок (1 = пн … 7 = вс)', 'list'], send_from: ['Писать первым с', 'time'], send_to: ['Писать первым до', 'time'],
      reply_from: ['Отвечать на входящие с', 'time'], reply_to: ['Отвечать до', 'time'], reply_delay_min: ['Пауза перед ответом, от (сек)', 'num'], reply_delay_max: ['Пауза перед ответом, до (сек)', 'num'],
      typing_ms_per_char: ['Скорость «набора», мс на символ', 'num'], gap_between_sends_sec: ['Пауза между первыми сообщениями разным людям, сек', 'num'], green_followups: ['Дожимы молчащим через GREEN-API (true / false)', 'bool'],
      duration_min: ['Длительность встречи, мин', 'num'], buffer_min: ['Перерыв между встречами, мин', 'num'], min_lead_hours: ['Не раньше чем через, часов', 'num'], days_ahead: ['Предлагать дни вперёд', 'num'],
      online_link: ['Ссылка на онлайн-встречу (Zoom / Meet)', 'text'], office_address: ['Адрес офиса', 'text'], default_format: ['Формат по умолчанию: online или offline', 'text'],
      model: ['Модель (пусто = из настроек запуска)', 'text'], temperature: ['Креативность 0–1 (пусто = по умолчанию)', 'num'], max_history: ['Сколько сообщений истории помнить', 'num'],
    };
    const val = settings[key];
    box.innerHTML = `<h2>${SETTINGS_TABS.find(t => t[0] === key)[1]}</h2><div class="grid g2" style="margin-top:10px">${Object.entries(val).map(([k, v]) => { const [l, t] = LABELS[k] || [k, typeof v === 'number' ? 'num' : 'text'];
      return `<label class="field"><span>${l}</span><input data-f="${k}" data-t="${t}" type="${t === 'num' ? 'number' : t === 'time' ? 'time' : 'text'}" step="any" value="${esc(Array.isArray(v) ? v.join(',') : v)}"></label>`; }).join('')}</div>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="sv">Сохранить</button></div>`;
    $('#sv').onclick = safe(() => { const o = {}; $$('[data-f]', box).forEach(i => { const t = i.dataset.t; o[i.dataset.f] = t === 'num' ? (i.value === '' ? '' : Number(i.value)) : t === 'list' ? i.value.split(',').map(Number).filter(Boolean) : t === 'bool' ? /^(true|1|да|on)$/i.test(i.value.trim()) : i.value; }); return save({ [key]: o }); });
  }
}

// ---------- тест-чат сценария: ничего не уходит в WhatsApp ----------
const PERSONAS = [
  ['Маркетолог автосалона, заинтересован, но спрашивает цифры', 'Маркетолог с вопросами'],
  ['Владелец стоматологии, занят, считает что дорого', 'Занятой владелец, «дорого»'],
  ['Секретарь компании, не решает по рекламе', 'Не ЛПР (секретарь)'],
  ['Скептик: считает, что рекламу в лифтах никто не смотрит, просит прислать КП', 'Скептик, «пришлите КП»'],
  ['Директор ресторана рядом с ЖК Legenda, готов встретиться если поймёт выгоду', 'Тёплый клиент'],
];
function testChat(box, key, saveDraft) {
  const t = { turns: [], step: 0, fields: {}, busy: false, client: { name: 'Айдар', company: '' }, persona: PERSONAS[0][0], custom: false };
  const draw = () => {
    box.innerHTML = `<div class="row"><h2 style="margin:0">Тест-чат</h2><span class="spacer"></span><button class="btn small ghost" id="tReset">Начать заново</button></div>
      <p class="hint">Проверьте, как бот отработает этот сценарий (черновик). Пишите как клиент или пусть клиента сыграет ИИ. В WhatsApp ничего не уходит</p>
      <div class="row" style="gap:6px;flex-wrap:wrap"><select id="tPersona" style="flex:1">${PERSONAS.map(([v, l]) => `<option value="${esc(v)}" ${!t.custom && v === t.persona ? 'selected' : ''}>${esc(l)}</option>`).join('')}<option value="" ${t.custom ? 'selected' : ''}>Свой характер…</option></select></div>
      <input id="tPersonaCustom" placeholder="Опишите клиента: кто он и как себя ведёт" style="margin-top:6px" ${t.custom ? '' : 'hidden'} value="${t.custom ? esc(t.persona) : ''}">
      <div class="msgs test-msgs" id="tMsgs">${t.turns.length ? t.turns.map(m => m.role === 'client'
        ? `<div class="bubble in"><span class="tx">${esc(m.text)}</span></div>`
        : m.media ? `<div class="bubble out media">${/\.(jpe?g|png|webp|gif)$/i.test(m.media) ? `<img src="/api/media-file?f=${encodeURIComponent(m.media)}" alt="">` : /\.(mp4|mov|m4v)$/i.test(m.media) ? `<video src="/api/media-file?f=${encodeURIComponent(m.media)}" controls preload="metadata"></video>` : /\.(mp3|ogg|opus|m4a|wav|aac)$/i.test(m.media) ? `<audio src="/api/media-file?f=${encodeURIComponent(m.media)}" controls></audio>` : '📄 ' + esc(m.media.split('/').pop())}</div>`
        : `<div class="bubble out"><span class="who">Бот${m.meta ? ' · ' + esc(m.meta) : ''}</span><span class="tx">${esc(m.text)}</span></div>`).join('')
        : '<div class="empty" style="margin:auto"><b>Пусто</b>Начните: «Бот пишет первым» или напишите как клиент</div>'}${t.busy ? '<div class="typing">' + esc(t.busy) + '</div>' : ''}</div>
      <div class="row" style="margin-top:8px"><input id="tIn" placeholder="Ответ клиента…" ${t.busy ? 'disabled' : ''}><button class="btn" id="tSend" ${t.busy ? 'disabled' : ''}>→</button></div>
      <div class="row" style="margin-top:8px;flex-wrap:wrap;gap:6px">
        ${t.turns.length ? '' : '<button class="btn small primary" id="tFirst" ' + (t.busy ? 'disabled' : '') + '>Бот пишет первым</button>'}
        <button class="btn small" id="tAi" ${t.busy ? 'disabled' : ''}>🎭 Ответит ИИ-клиент</button>
        <button class="btn small" id="tAuto" ${t.busy ? 'disabled' : ''}>▶ Авто-диалог 5 ходов</button>
      </div>`;
    const ms = $('#tMsgs', box); ms.scrollTop = ms.scrollHeight;
    $('#tPersona', box).onchange = e => { t.custom = e.target.value === ''; t.persona = t.custom ? '' : e.target.value; $('#tPersonaCustom', box).hidden = !t.custom; };
    $('#tPersonaCustom', box).oninput = e => { t.persona = e.target.value; };
    $('#tReset', box).onclick = () => { t.turns = []; t.step = 0; t.fields = {}; draw(); };
    $('#tSend', box).onclick = () => clientSays($('#tIn', box).value);
    $('#tIn', box).onkeydown = e => { if (e.key === 'Enter') clientSays(e.target.value); };
    $('#tFirst', box)?.addEventListener('click', safe(async () => {
      await saveDraft();
      const p = await api(`/scenarios/${key}/preview`, { method: 'POST', body: { name: t.client.name, company: t.client.company, version: 'draft' } });
      if (p.ai) {
        t.busy = 'бот пишет первым…'; draw();
        try {
          const r = await api(`/scenarios/${key}/test`, { method: 'POST', body: { opener: true, turns: [], client: t.client } });
          r.messages.forEach((m, i, a) => t.turns.push({ role: 'bot', text: m, meta: i === a.length - 1 ? 'первое сообщение от ИИ' : '' }));
        } finally { t.busy = false; draw(); }
        return;
      }
      if (p.first) t.turns.push({ role: 'bot', text: p.first + (p.attach?.kind === 'link' ? '\n' + p.attach.url : ''), meta: 'шаблон 1' });
      if (p.attach?.file) t.turns.push({ role: 'bot', text: '[файл]', media: p.attach.file });
      t.step = 1; draw();
    }));
    $('#tAi', box).onclick = safe(async () => { await aiClient(); });
    $('#tAuto', box).onclick = safe(async () => { for (let i = 0; i < 5; i++) { if (!(await aiClient())) break; } });
  };
  const botAnswer = async () => {
    await saveDraft();
    t.busy = 'бот думает…'; draw();
    try {
      const r = await api(`/scenarios/${key}/test`, { method: 'POST', body: { turns: t.turns, step: t.step, fields: t.fields, client: t.client } });
      if (r.step) t.step = r.step; Object.assign(t.fields, r.fields || {});
      const meta = [r.step ? 'шаг ' + r.step : '', r.off_script ? 'ответил по базе' : '', r.kb_used?.length ? 'опирался на: ' + r.kb_used.join(', ') : '',
        { book_meeting: '✅ назначил встречу', need_human: '🙋 позвал менеджера', opt_out: 'клиент отписался', lost: 'отказ', nurture: 'вернуться позже', cancel_meeting: 'отменил встречу' }[r.action?.type] || '',
        r.media?.length ? '📎 ' + r.media.map(m => m.split('/').pop()).join(', ') : '', r.buttons?.length ? 'кнопки: ' + r.buttons.join(' | ') : '', (r.ms / 1000).toFixed(1) + ' с'].filter(Boolean).join(' · ');
      const msgs = r.messages.length ? r.messages : ['(бот решил не отвечать)'];
      t.turns.push({ role: 'bot', text: msgs[0], meta: msgs.length === 1 ? meta : '' });
      (r.media || []).forEach(f => t.turns.push({ role: 'bot', text: '[файл: ' + f + ']', media: f }));
      msgs.slice(1).forEach((m, i, a) => t.turns.push({ role: 'bot', text: m, meta: i === a.length - 1 ? meta : '' }));
      return r;
    } finally { t.busy = false; draw(); }
  };
  const clientSays = safe(async text => {
    text = String(text || '').trim(); if (!text || t.busy) return;
    t.turns.push({ role: 'client', text }); draw(); await botAnswer();
  });
  const aiClient = async () => {
    if (t.busy) return false;
    const pers = t.persona;
    t.busy = 'клиент печатает…'; draw();
    let text;
    try { text = (await api(`/scenarios/${key}/play-client`, { method: 'POST', body: { persona: pers, turns: t.turns } })).text; }
    finally { t.busy = false; draw(); }
    t.turns.push({ role: 'client', text }); draw();
    const r = await botAnswer();
    return !['book_meeting', 'opt_out', 'lost', 'need_human'].includes(r?.action?.type);
  };
  draw();
}


// =====================================================================
// ВСТРЕЧИ
// =====================================================================
async function meetings() {
  const [rows, mgrs] = await Promise.all([api('/meetings?past_days=14'), api('/managers')]);
  const now = Date.now();
  const open = rows.filter(m => m.status === 'planned' && new Date(m.starts_at) < now);
  let lastDay = '';
  main.innerHTML = `<div class="page-head"><div><h1>Встречи</h1><p>Сюда падают все встречи, которые назначил бот. После встречи отметьте итог: так бот учится и не теряет клиентов</p></div>
    <a class="btn" href="#/settings/team">Графики менеджеров</a></div>
    ${open.length ? `<div class="alert-banner amber">Отметьте итог у ${open.length} прошедших встреч. Если клиент не пришёл, бот сам предложит новое время.</div>` : ''}
    ${!mgrs.filter(g => g.active).length ? `<div class="alert-banner red"><b>Нет менеджеров.</b> Без них бот не сможет назначать встречи. Добавьте их в «Настройки → Менеджеры».</div>` : ''}
    ${rows.length ? rows.map(m => {
      const day = fmtDay(m.starts_at); const head = day !== lastDay ? `<div class="m-day">${esc(day)}</div>` : ''; lastDay = day;
      const past = new Date(m.starts_at) < now;
      return `${head}<div class="m-row ${past && m.status === 'planned' ? 'past-open' : ''}">
        <div class="t">${fmtTime(m.starts_at)}</div>
        <div><b><a href="#/dialogs/${m.contact_id}">${esc(m.name || '+' + m.phone)}</a></b> <small class="muted">${esc(m.company || '')}</small><br><small class="muted">${esc(m.summary || '')}</small></div>
        <select data-mgr="${m.id}" aria-label="Менеджер"><option value="">Без менеджера</option>${mgrs.map(g => `<option value="${g.id}" ${g.id === m.manager_id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
        <div><span class="chip">${m.format === 'offline' ? 'Офлайн' : 'Онлайн'}</span> <small class="muted">${esc(m.place || '')}</small></div>
        <div class="row">${m.status === 'planned' ? `<button class="btn small" data-st="done" data-id="${m.id}">Состоялась</button><button class="btn small" data-st="no_show" data-id="${m.id}">Не пришёл</button><button class="btn small ghost" data-st="cancelled" data-id="${m.id}">Отмена</button>`
          : `<span class="chip ${m.status === 'done' ? 'green' : 'red'}">${{ done: 'Состоялась', no_show: 'Не пришёл', cancelled: 'Отменена', moved: 'Перенесена' }[m.status]}</span>`}</div>
      </div>`;
    }).join('') : '<div class="card empty"><b>Встреч пока нет</b>Когда бот договорится с клиентом, встреча появится здесь и придёт менеджеру в Telegram</div>'}`;
  $$('[data-st]', main).forEach(b => b.onclick = safe(async () => {
    await api('/meetings/' + b.dataset.id, { method: 'PATCH', body: { status: b.dataset.st } });
    toast(b.dataset.st === 'no_show' ? 'Бот предложит клиенту другое время' : 'Итог сохранён'); meetings();
  }));
  $$('[data-mgr]', main).forEach(s => s.onchange = safe(async () => { await api('/meetings/' + s.dataset.mgr, { method: 'PATCH', body: { manager_id: Number(s.value) || null } }); toast('Менеджер изменён'); }));
}


function uploadModal() {
  const FIELDS = { phone: 'Телефон *', name: 'Имя', company: 'Компания', position: 'Должность', segment: 'Сегмент', city: 'Город', note: 'Заметка' };
  modal(`<h2>Загрузить базу</h2>
    <label class="field"><span>Название базы</span><input id="ln" placeholder="Например: Автодилеры Алматы, декабрь"></label>
    <label class="field" style="margin-top:10px"><span>Файл CSV</span><input type="file" id="lf" accept=".csv,.txt,.tsv"></label>
    <label class="field" style="margin-top:10px"><span>или вставьте столбцы из Excel / Google Таблиц (с заголовками)</span><textarea id="lt" placeholder="Телефон	Имя	Компания	Должность"></textarea></label>
    <div id="pv" style="margin-top:12px"></div>
    <p class="form-error" id="le"></p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="li" disabled>Загрузить</button></div>`, (el, close) => {
    let mapping = {};
    const preview = safe(async () => {
      const text = $('#lt', el).value; if (!text.trim()) { $('#pv', el).innerHTML = ''; $('#li', el).disabled = true; return; }
      const p = await api('/lists/preview', { method: 'POST', body: { text } });
      mapping = p.mapping;
      $('#pv', el).innerHTML = `<p><b>${p.total}</b> строк. Проверьте, какие колонки за что отвечают:</p>
        <div class="grid g2">${Object.entries(FIELDS).map(([k, l]) => `<label class="field"><span>${l}</span><select data-map="${k}"><option value="">—</option>${p.header.map((h, i) => `<option value="${i}" ${mapping[k] === i ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></label>`).join('')}</div>
        <p class="hint" style="margin-top:8px">Пример: ${esc((p.rows[0] || []).join(' · '))}</p>`;
      $$('[data-map]', el).forEach(s => s.onchange = () => { mapping[s.dataset.map] = s.value === '' ? undefined : +s.value; $('#li', el).disabled = mapping.phone === undefined; });
      $('#li', el).disabled = mapping.phone === undefined;
    });
    $('#lt', el).oninput = () => { clearTimeout(el._t); el._t = setTimeout(preview, 300); };
    $('#lf', el).onchange = async e => { const f = e.target.files[0]; if (!f) return; const buf = await f.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf); if (text.includes('�')) text = new TextDecoder('windows-1251').decode(buf);
      $('#lt', el).value = text; if (!$('#ln', el).value) $('#ln', el).value = f.name.replace(/\.\w+$/, ''); preview(); };
    $('#li', el).onclick = async () => {
      try { const r = await api('/lists/import', { method: 'POST', body: { name: $('#ln', el).value, text: $('#lt', el).value, mapping } });
        close(); toast(`Добавлено ${r.added}, обновлено ${r.updated}. Пропущено: неверный номер ${r.skipped_bad}, просили не писать ${r.skipped_optout}, уже в работе ${r.skipped_active}`); mailing();
      } catch (e) { $('#le', el).textContent = e.message; }
    };
  });
}


function newContactModal() {
  modal(`<h2>Новый контакт</h2>
    <div class="grid g2"><label class="field"><span>Телефон <b>*</b></span><input id="p" placeholder="+7 701 123 45 67"></label><label class="field"><span>Имя</span><input id="n"></label>
    <label class="field"><span>Компания</span><input id="co"></label><label class="field"><span>Должность</span><input id="po"></label></div>
    <p class="form-error" id="er"></p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="sv">Добавить</button></div>`, (el, close) => {
    $('#sv', el).onclick = async () => { try { const c = await api('/contacts', { method: 'POST', body: { phone: $('#p', el).value, name: $('#n', el).value, company: $('#co', el).value, position: $('#po', el).value } }); close(); location.hash = '#/dialogs/' + c.id; } catch (e) { $('#er', el).textContent = e.message; } };
  });
}


async function team(box) {
  const [mgrs, o] = await Promise.all([api('/managers'), api('/overview?days=1')]);
  const DAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
  const m = o.mode;
  box.innerHTML = `<div class="row" style="margin-bottom:12px"><p class="muted" style="margin:0">Менеджеры, которым бот передаёт встречи, и состояние подключений</p><span class="spacer"></span><button class="btn primary" id="addM">Добавить менеджера</button></div>
  <div class="grid g-main">
    <div class="card"><h2>Менеджеры</h2>
      ${mgrs.length ? `<table><thead><tr><th>Имя</th><th>График</th><th>Telegram</th><th>Встреч впереди</th><th></th></tr></thead><tbody>
      ${mgrs.map(g => `<tr style="${g.active ? '' : 'opacity:.45'}"><td><b>${esc(g.name)}</b><br><small class="muted">${esc(g.phone || '')}</small></td>
        <td>${String(g.work_days).split(',').map(d => DAYS[d - 1]).join(', ')}<br><small class="muted">${esc(g.work_from)}–${esc(g.work_to)}</small></td>
        <td>${g.telegram_chat_id ? '<span class="chip green">есть</span>' : '<span class="chip">нет</span>'}</td><td>${g.upcoming}</td>
        <td class="row"><button class="btn small" data-ed="${g.id}">Изменить</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty"><b>Менеджеров нет</b>Добавьте хотя бы одного: бот назначает встречи только в свободное время менеджеров</div>'}
    </div>
    <div class="card"><h2>Подключения</h2>
      <ol class="steps">
        <li class="${m.sandbox ? '' : 'done'}"><div><b>WhatsApp</b><br><small class="muted">${m.sandbox ? 'Не подключён. Запустите настройку заново (README)' : 'Подключён через ' + esc(m.provider) + (m.waState ? ', состояние номера: ' + esc(m.waState) : '')}</small></div></li>
        <li class="${m.mockBrain ? '' : 'done'}"><div><b>Мозг бота (ИИ)</b><br><small class="muted">${m.mockBrain ? 'Нет ключа OpenAI или Claude: бот отвечает демо-правилами' : esc(m.brain)}</small></div></li>
        <li class="${mgrs.some(g => g.active) ? 'done' : ''}"><div><b>Менеджеры с графиком</b><br><small class="muted">Нужны, чтобы назначать встречи</small></div></li>
        <li class="${m.telegram ? 'done' : ''}"><div><b>Telegram-уведомления</b><br><small class="muted">${m.telegram ? 'Подключены' : 'TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID: встречи и тревоги в группу отдела'}</small></div></li>
        <li class="${m.crm ? 'done' : ''}"><div><b>Передача в CRM</b><br><small class="muted">${m.crm ? 'Подключена' : 'CRM_WEBHOOK_URL: встречи уходят в CRM Elevision автоматически'}</small></div></li>
      </ol>
    </div>
  </div>`;
  const edit = g => modal(`<h2>${g ? 'Менеджер' : 'Новый менеджер'}</h2>
    <div class="grid g2"><label class="field"><span>Имя <b>*</b></span><input id="mn" value="${esc(g?.name || '')}"></label><label class="field"><span>Телефон</span><input id="mp" value="${esc(g?.phone || '')}"></label>
    <label class="field"><span>Работает с</span><input type="time" id="mf" value="${esc(g?.work_from || '10:00')}"></label><label class="field"><span>до</span><input type="time" id="mt" value="${esc(g?.work_to || '18:00')}"></label></div>
    <div class="field" style="margin-top:10px"><span>Дни встреч</span><div class="row">${DAYS.map((d, i) => `<label class="row" style="gap:4px"><input type="checkbox" value="${i + 1}" style="width:auto" ${(g?.work_days || '1,2,3,4,5').split(',').includes(String(i + 1)) ? 'checked' : ''}>${d}</label>`).join('')}</div></div>
    <label class="field" style="margin-top:10px"><span>Telegram chat id (личные уведомления о встречах)</span><input id="mc" value="${esc(g?.telegram_chat_id || '')}"><span class="hint">Менеджер пишет вашему Telegram-боту /start, chat id можно узнать у @userinfobot</span></label>
    ${g ? `<label class="row" style="margin-top:10px"><input type="checkbox" id="ma" style="width:auto" ${g.active ? 'checked' : ''}> Активен (получает новые встречи)</label>` : ''}
    <p class="form-error" id="me"></p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="ms">Сохранить</button></div>`, (el, close) => {
    $('#ms', el).onclick = async () => {
      const body = { name: $('#mn', el).value.trim(), phone: $('#mp', el).value, work_from: $('#mf', el).value, work_to: $('#mt', el).value,
        work_days: $$('input[type=checkbox][value]', el).filter(i => i.checked).map(i => i.value).join(','), telegram_chat_id: $('#mc', el).value.trim(), active: g ? $('#ma', el).checked : 1 };
      try { if (!body.name) throw new Error('Укажите имя'); if (!body.work_days) throw new Error('Выберите хотя бы один день');
        await api(g ? '/managers/' + g.id : '/managers', { method: g ? 'PATCH' : 'POST', body }); close(); toast('Сохранено'); team(box); } catch (e) { $('#me', el).textContent = e.message; }
    };
  });
  $('#addM', box).onclick = () => edit(null);
  $$('[data-ed]', box).forEach(b => b.onclick = () => edit(mgrs.find(g => g.id === +b.dataset.ed)));
}



// =====================================================================
// ПОИСК КЛИЕНТОВ: ниша → компании и ЛПР → бот пишет и доводит до встречи
// =====================================================================
const GRADE_TONE = { A: 'green', B: 'blue', C: '' };
const BUDGET_TONE = { 'очень высокий': 'green', 'высокий': 'green', 'средний': 'blue', 'низкий': '' };
const LS = { niche: '', filter: 'all', q: '', meta: null, searchId: null };
const leadStage = r => r.dm_stage ? '<small>ЛПР:</small> ' + stageChip(r.dm_stage) + (r.meetings ? ' <span class="chip green">встреча</span>' : '')
  : r.contact_id ? (r.bot_stage ? stageChip(r.bot_stage) : '<span class="chip">у бота</span>') + (r.meetings ? ' <span class="chip green">встреча</span>' : '')
  : r.excluded ? `<span class="chip">${esc(r.excluded)}</span>` : r.bot_phone ? '<span class="chip blue">готов</span>' : '<span class="chip amber">нет мобильного</span>';

async function leadsPage(arg) {
  const meta = LS.meta = await api('/leads/meta');
  const s = meta.settings;
  const run = meta.searches.find(x => x.status === 'running');
  if (run) LS.searchId = run.id;
  const noKeys = !s.has_twogis && !s.has_google;
  main.innerHTML = `
  <div class="page-head"><div><h1>Поиск клиентов</h1><p>Выберите нишу. Система найдёт компании и тех, кто решает по рекламе, а бот напишет им и доведёт до встречи</p></div>
    <div class="row"><a class="chip ${s.autopilot ? 'green' : ''}" href="#/settings/leads" title="Настройки поиска">${s.autopilot ? 'Автопилот включён' : 'Автопилот выключен'}</a></div></div>
  ${noKeys ? `<div class="alert-banner amber"><div><b>Ключей 2GIS и Google нет.</b> Поиск пойдёт только по бесплатной OpenStreetMap, компаний будет мало. Ключ добавляется в <a href="#/settings/leads">Настройки → Поиск клиентов</a>. Посмотреть, как всё работает, можно на примере ниже.</div></div>` : ''}
  <div class="card">
    <h2>1. Какую нишу ищем</h2>
    <div class="tiles" id="niches">${meta.niches.map(n => `<button class="tile ${n.key === LS.niche ? 'on' : ''}" data-k="${n.key}"><b>${esc(n.title)}</b><small>${esc(n.segment)}</small></button>`).join('')}</div>
    <div class="row" style="margin-top:14px;flex-wrap:wrap">
      <label class="field inline"><span>Город</span><select id="city">${meta.cities.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
      <label class="field inline"><span>Сколько компаний</span><input id="limit" type="number" min="5" max="200" value="30" style="width:90px"></label>
      <span class="spacer"></span>
      <button class="btn ghost" id="demoBtn">Пример: застройщики Алматы</button>
      <button class="btn" id="listBtn">Свой список</button>
      <button class="btn primary" id="findBtn" ${LS.niche ? '' : 'disabled'}>Найти клиентов</button>
    </div>
    <div id="progress"></div>
  </div>
  <div class="grid g6" id="kpis" style="margin-top:16px"></div>
  <div class="card" style="margin-top:16px">
    <div class="row" style="flex-wrap:wrap;gap:10px">
      <h2 style="margin:0">2. Найденные компании</h2><span class="spacer"></span>
      <div class="seg" role="group" aria-label="Фильтр">${[['all', 'Все'], ['A', 'Класс A'], ['ready', 'Готовы для бота'], ['sent', 'У бота']].map(([k, l]) => `<button data-f="${k}" class="${LS.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <select id="nicheF" aria-label="Ниша"><option value="">Все ниши</option>${meta.niches.map(n => `<option value="${n.key}" ${LS.niche === n.key ? 'selected' : ''}>${esc(n.title)}</option>`).join('')}</select>
      <input type="search" id="lq" placeholder="Компания или ЛПР" value="${esc(LS.q)}" style="width:200px" aria-label="Поиск">
    </div>
    <div id="leadTable" style="margin-top:12px"></div>
    <div class="row" style="margin-top:14px"><a class="btn ghost" id="csvBtn" href="#">Выгрузить в Excel</a><span class="spacer"></span><button class="btn primary" id="toBot" disabled>Передать боту</button></div>
  </div>`;
  $$('#niches .tile').forEach(b => b.onclick = () => { LS.niche = b.dataset.k; $$('#niches .tile').forEach(x => x.classList.toggle('on', x === b)); $('#findBtn').disabled = false; $('#nicheF').value = LS.niche; loadLeads(); });
  $('#findBtn').onclick = safe(() => startLeadSearch({ niche: LS.niche, city: $('#city').value, limit: $('#limit').value }));
  $('#demoBtn').onclick = safe(() => { LS.niche = 'developers'; return startLeadSearch({ demo: true }); });
  $('#listBtn').onclick = () => listModal();
  $$('.seg button', main).forEach(b => b.onclick = () => { LS.filter = b.dataset.f; $$('.seg button', main).forEach(x => x.classList.toggle('on', x === b)); loadLeads(); });
  $('#nicheF').onchange = e => { LS.niche = e.target.value; loadLeads(); };
  let t; $('#lq').oninput = e => { clearTimeout(t); t = setTimeout(() => { LS.q = e.target.value; loadLeads(); }, 250); };
  $('#csvBtn').onclick = e => { e.preventDefault(); location.href = '/api/leads/export.csv' + (LS.niche ? '?niche=' + LS.niche : ''); };
  $('#toBot').onclick = () => toBotModal();
  await Promise.all([loadLeads(), showProgress()]);
  if (arg) openLead(arg);
  let lt; unsub = onLive(d => {
    if (state.page !== 'leads') return;
    clearTimeout(lt); lt = setTimeout(safe(async () => { if (d.scopes?.includes('leads')) await showProgress(); await loadLeads(); }), 400);
  });
  state.timer = setInterval(safe(async () => { if (LS.searchId) await showProgress(); }), 3000);
}

async function startLeadSearch(body) {
  const r = await api('/leads/search', { method: 'POST', body });
  LS.searchId = r.id; toast('Поиск запущен');
  await showProgress();
}

async function showProgress() {
  const box = $('#progress'); if (!box || !LS.searchId) return;
  const s = await api('/leads/search/' + LS.searchId);
  if (!s.id) return;
  const lastLine = String(s.log || '').trim().split('\n').pop();
  if (s.status === 'running') {
    const w = s.total_n ? Math.round(s.done_n / s.total_n * 100) : 8;
    box.innerHTML = `<div class="progress"><div class="row"><b>${esc(s.step || 'Ищу')}</b><span class="spacer"></span><small>${s.total_n ? `${s.done_n} из ${s.total_n}` : ''}</small></div>
      <div class="bar"><i style="width:${w}%"></i></div><small>${esc(lastLine)}</small></div>`;
  } else if (s.status === 'error') {
    box.innerHTML = `<div class="alert-banner red" style="margin:14px 0 0"><b>Поиск остановился.</b>&nbsp;${esc(s.error || '')}</div>`; LS.searchId = null;
  } else {
    box.innerHTML = `<div class="alert-banner blue" style="margin:14px 0 0"><div><b>Готово.</b> ${esc(lastLine)}</div></div>`;
    LS.searchId = null; loadLeads();
  }
}

async function loadLeads() {
  const p = new URLSearchParams();
  if (LS.niche) p.set('niche', LS.niche);
  if (LS.filter === 'A') p.set('grade', 'A'); else if (LS.filter !== 'all') p.set('bot', LS.filter);
  if (LS.q) p.set('q', LS.q);
  const { rows, summary: s } = await api('/leads?' + p);
  if (!$('#leadTable')) return;
  $('#kpis').innerHTML = [kpi('Компаний', s.total), kpi('Класс A', s.a, 'подходят лучше всего'), kpi('ЛПР с именем', s.named),
    kpi('Готовы для бота', s.ready, 'есть мобильный'), kpi('У бота', s.sent), kpi('Встреч', s.meetings)].join('');
  const btn = $('#toBot'); btn.disabled = !s.ready; btn.textContent = s.ready ? `Передать боту (${s.ready})` : 'Передать боту';
  $('#leadTable').innerHTML = rows.length ? `<table class="leads"><thead><tr><th>Класс</th><th>Компания</th><th>Кто решает по рекламе</th><th>Номер для бота</th><th>Бюджет на рекламу</th><th>Статус</th></tr></thead><tbody>
    ${rows.map(r => `<tr data-id="${r.id}" class="${r.excluded ? 'dim' : ''}">
      <td><span class="chip ${GRADE_TONE[r.grade] || ''}">${esc(r.grade || '—')}</span></td>
      <td><b>${esc(r.name)}</b><br><small>${esc((r.website || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</small></td>
      <td>${r.main_name ? `<b>${esc(r.main_name)}</b><br><small>${esc(r.main_role || '')}</small>` : '<small class="muted">не нашли, бот узнает</small>'}</td>
      <td>${r.bot_phone ? `${esc(prettyPhone(r.bot_phone))}<br><small>${r.bot_kind === 'lpr' ? 'лично ЛПР' : 'общий номер компании'}</small>` : '<small class="muted">нет мобильного</small>'}</td>
      <td>${r.budget_level ? `<span class="chip ${BUDGET_TONE[r.budget_level] || ''}">${esc(r.budget_level)}</span>` : '<small class="muted">нет данных</small>'}</td>
      <td>${leadStage(r)}${r.contact_of_dm && !r.dm_stage ? '<br><small>бот узнал контакт ЛПР</small>' : ''}</td></tr>`).join('')}</tbody></table>`
    : `<div class="empty"><b>${LS.niche || LS.q || LS.filter !== 'all' ? 'Ничего не нашлось' : 'Пока пусто'}</b>${LS.filter !== 'all' || LS.q ? 'Попробуйте другой фильтр' : 'Выберите нишу сверху и нажмите «Найти клиентов». Или посмотрите пример.'}</div>`;
  $$('#leadTable tr[data-id]').forEach(tr => tr.onclick = () => openLead(tr.dataset.id));
}
const prettyPhone = n => { const d = String(n).replace(/\D/g, ''); return d.length === 11 ? `+${d[0]} ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : n; };
const extLink = (u, t) => u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t || u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 48))}</a>` : '';

async function openLead(id) {
  const l = await api('/leads/' + id);
  history.replaceState(null, '', '#/leads/' + l.id);
  const c = l.card, m = c.main, b = l.bot;
  const people = c.roles.map(r => `<div class="role-row ${r.people.length ? '' : 'empty-role'}"><span class="role-label">${esc(r.label)}</span><div>${r.people.length
    ? r.people.map(p => `<div><b>${esc(p.name)}</b>${p.main ? ' <span class="chip blue">главный</span>' : ''}${p.current_code === 'left' ? ' <span class="chip red">ушёл</span>' : ''}<br><small>${esc(p.position || '')}${p.phone ? ' · ' + esc(p.phone) : ''}${p.email ? ' · ' + esc(p.email) : ''}${p.source ? ' · ' + extLink(p.source, 'источник') : ''}</small></div>`).join('')
    : `<small class="muted">не найден · искать: ${Object.entries(r.search).map(([k, u]) => extLink(u, k)).join(' · ')}</small>`}</div></div>`).join('');
  let botBlock;
  if (b) {
    botBlock = `<div class="row"><b>Бот ведёт</b>${stageChip(b.stage)}${b.needs_human ? '<span class="chip red">нужен человек</span>' : ''}<span class="spacer"></span><a class="btn small" href="#/dialogs/${b.id}">Открыть диалог</a></div>
      ${b.summary ? `<p class="muted" style="margin:6px 0 0">${esc(b.summary)}</p>` : ''}
      ${b.contact_of_dm ? `<div class="note-box" style="margin-top:10px">Бот узнал контакт ЛПР: <b>${esc(b.contact_of_dm)}</b>${l.dm_contact ? `<br><a href="#/dialogs/${l.dm_contact.id}">Бот уже пишет ему</a> ${stageChip(l.dm_contact.stage)}` : '<br><button class="btn small primary" id="dmBtn" style="margin-top:8px">Написать ЛПР</button>'}</div>` : ''}
      ${l.meetings.length ? `<p style="margin:8px 0 0"><span class="chip green">Встреча</span> ${esc(fmtDay(l.meetings[0].starts_at))}, ${esc(fmtTime(l.meetings[0].starts_at))}</p>` : ''}`;
  } else if (l.bot_target) {
    botBlock = `<div class="row"><b>Бот напишет на ${esc(l.bot_target.pretty)}</b><span class="spacer"></span>${l.excluded ? '' : '<button class="btn small primary" id="oneBot">Передать боту</button>'}</div>
      <p class="muted" style="margin:6px 0 0">${l.bot_target.kind === 'lpr' ? `Это рабочий мобильный ${esc(l.bot_target.name)}. Бот предложит встречу ему напрямую.` : 'Это общий номер компании. Бот вежливо узнает, кто отвечает за рекламу, возьмёт его контакт и напишет уже ему.'}</p>`;
  } else botBlock = `<p class="muted" style="margin:0">Мобильного номера нет, бот написать не сможет. Позвоните по городскому номеру или напишите на почту отдела.</p>`;
  modal(`<div class="row"><h2 style="margin:0">${esc(l.name)}</h2><span class="chip ${GRADE_TONE[l.grade] || ''}">Класс ${esc(l.grade || '—')}</span>${l.excluded ? `<span class="chip">${esc(l.excluded)}</span>` : ''}<span class="spacer"></span><button class="btn ghost" data-close>Закрыть</button></div>
    <p class="muted" style="margin:4px 0 14px">${[l.niche_title, l.city, l.address, extLink(l.website)].filter(Boolean).join(' · ')}</p>
    <div class="grid g2">
      <div class="card soft"><span class="label">Кто решает по рекламе</span>${m ? `<h3 style="margin:4px 0">${esc(m.name)}</h3><small>${esc(m.position || m.role_label)}${m.current ? ' · ' + esc(m.current) : ''}</small>${m.phone ? `<div style="margin-top:6px"><b>${esc(m.phone)}</b></div>` : ''}` : `<h3 style="margin:4px 0">Не нашли по имени</h3><small>Ищем: ${esc(c.main_wanted || 'директор по маркетингу')}. Бот узнает у компании</small>`}</div>
      <div class="card soft"><span class="label">Бюджет на рекламу в год</span>${l.budget && l.budget.level ? `<h3 style="margin:4px 0">${l.budget.low_mln}–${l.budget.high_mln} млн ₸</h3><small>${esc(l.budget.level)} · оценка: ${esc(l.budget.how)}</small>` : '<h3 style="margin:4px 0">Нет данных</h3><small>Сайт и реестр не дали цифр</small>'}
        <div style="margin-top:6px"><small>Где реклама сейчас: ${extLink(c.ad_library.meta, 'Meta')} · ${extLink(c.ad_library.google, 'Google')}</small></div></div>
    </div>
    <div class="card soft" style="margin-top:12px">${botBlock}</div>
    <div class="card soft" style="margin-top:12px"><div class="row"><div><b>Контакты через Void</b><br><small class="muted">Телефоны, почта и места работы из базы @Voidtebot</small></div><span class="spacer"></span><button class="btn small" id="voidBtn">Найти в Void</button></div>
      <p class="muted" style="margin:6px 0 0">${l.lpr?.report_url ? `Уже прикреплён отчёт: ${extLink(l.lpr.report_url, 'открыть')}` : 'Скопируйте готовый запрос, отправьте боту @Voidtebot и вставьте сюда ссылку на отчёт или его ответ — контакты добавятся в карточку.'}</p></div>
    ${c.route?.length ? `<h3 style="margin:18px 0 6px">Как выйти на ЛПР</h3><ol class="route">${c.route.map(r => `<li>${esc(r.text)}${r.value ? ` <b>${esc(r.value)}</b>` : ''}</li>`).join('')}</ol>` : ''}
    <h3 style="margin:18px 0 6px">Ключевые люди</h3><div class="roles">${people}</div>
    ${c.others?.length ? `<p class="muted" style="margin-top:8px">Ещё в компании: ${c.others.map(p => esc(p.name + (p.position ? ' (' + p.position + ')' : ''))).join(', ')}</p>` : ''}
    <h3 style="margin:18px 0 6px">Телефоны и почта</h3>
    <div class="clist">${l.phones.map(p => `<div><b>${esc(p.number)}</b> <small>${esc(p.kind)}${p.label ? ' · ' + esc(p.label) : ''}</small></div>`).join('') || '<small class="muted">нет</small>'}
      ${(l.emails || []).map(e => `<div>${esc(e)}</div>`).join('')}${(l.dept_contacts || []).map(d => `<div><small>${esc(d.dept)}: ${esc(d.value)}</small></div>`).join('')}${l.instagram ? `<div>${extLink('https://instagram.com/' + l.instagram, 'Instagram @' + l.instagram)}</div>` : ''}</div>
    ${l.signals?.length ? `<h3 style="margin:18px 0 6px">Почему сейчас</h3><ul class="plain">${l.signals.map(s => `<li>${esc(s.text)} ${s.source ? extLink(s.source, 'источник') : ''}</li>`).join('')}</ul>` : ''}
    ${l.notes?.length ? `<details style="margin-top:14px"><summary>Заметки и проверка</summary>${l.notes.map(n => `<p class="muted">${esc(n)}</p>`).join('')}</details>` : ''}
    ${l.sources?.length ? `<details style="margin-top:8px"><summary>Источники (${l.sources.length})</summary>${l.sources.map(s => `<div><small>${extLink(s)}</small></div>`).join('')}</details>` : ''}
    <div class="modal-actions"><button class="btn danger" id="delLead">Удалить из базы</button></div>`,
  (el, close) => {
    $('#oneBot', el)?.addEventListener('click', () => { close(); toBotModal([l.id]); });
    $('#voidBtn', el)?.addEventListener('click', () => { close(); voidModal(l); });
    $('#dmBtn', el)?.addEventListener('click', safe(async () => { const r = await api(`/leads/${l.id}/follow-dm`, { method: 'POST' }); toast(`ЛПР ${prettyPhone(r.phone)} добавлен в рассылку бота`); close(); loadLeads(); }));
    $('#delLead', el).onclick = safe(async () => { close(); if (!(await confirmBox('Удалить компанию из базы?', 'Переписка бота, если была, останется в «Диалогах».', 'Удалить', true))) return; await api('/leads/' + l.id, { method: 'DELETE' }); loadLeads(); });
    $$('[data-close]', el).forEach(x => x.addEventListener('click', () => history.replaceState(null, '', '#/leads')));
  }, true);
}

const copyText = async t => {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove(); return ok;
};
async function voidModal(l) {
  const q = await api(`/leads/${l.id}/void`);
  const items = [...(q.people || []).map(x => ({ ...x, kind: 'person' })), ...(q.companies || []).map(x => ({ ...x, kind: 'company' }))];
  if (!items.length) return toast('Для этой компании Void-запрос не нужен: ФИО и так известны или все контакты уже есть');
  modal(`<div class="row"><h2 style="margin:0">Контакты через Void</h2><span class="spacer"></span><a class="btn small" href="https://t.me/Voidtebot" target="_blank" rel="noopener noreferrer">Открыть @Voidtebot</a><button class="btn ghost" data-close>Закрыть</button></div>
    <p class="muted" style="margin:4px 0 12px">Выберите строку, скопируйте запрос и отправьте боту. Затем вставьте в поле ниже ссылку на отчёт или весь ответ бота и нажмите «Прикрепить».</p>
    <div class="clist" id="vqItems">${items.map((x, i) => `<div class="card soft" style="margin-bottom:8px" data-vi="${i}"><div class="row"><b>${esc(x.name || 'Компания целиком')}</b> <small class="muted">${esc(x.kind === 'company' ? 'обратный поиск по компании' : (x.position || ''))}</small><span class="spacer"></span><button class="btn small" data-copy="${i}">Скопировать запрос</button><button class="btn small ghost" data-pick="${i}">Прикрепить</button></div>
      <pre style="white-space:pre-wrap;margin:8px 0 0;font-family:inherit">${esc(x.prompt)}</pre>${x.queries?.length ? `<small class="muted">Запросов: ${x.queries.map(v => esc(v)).join(' · ')}</small>` : ''}</div>`).join('')}</div>
    <div class="card soft" style="margin-top:12px"><h3 style="margin:0 0 8px">Прикрепить ответ</h3>
      <label class="field"><span>К кому</span><select id="vTarget">${items.map((x, i) => `<option value="${i}">${esc((x.name || 'Компания') + (x.kind === 'company' ? ' — имя не указано' : ''))}</option>`).join('')}</select></label>
      <label class="field"><span>ФИО человека из отчёта (если нужно уточнить)</span><input id="vName" placeholder="Можно оставить пустым — возьмём из отчёта"></label>
      <label class="field"><span>Ссылка на отчёт или ответ бота</span><textarea id="vText" rows="4" placeholder="https://report.void.ltd/... или текст ответа Void"></textarea></label>
      <p class="form-error" id="vErr"></p>
      <div class="modal-actions"><button class="btn primary" id="vAttach">Прикрепить</button></div></div>`,
  (el, close) => {
    const target = $('#vTarget', el), name = $('#vName', el), text = $('#vText', el), err = $('#vErr', el);
    const pick = i => { target.value = String(i); name.value = items[i].name || ''; text.focus(); text.scrollIntoView({ block: 'center' }); };
    $$('[data-pick]', el).forEach(b => b.onclick = () => pick(b.dataset.pick));
    $$('[data-copy]', el).forEach(b => b.onclick = async () => { const ok = await copyText(items[b.dataset.copy].prompt); b.textContent = ok ? 'Скопировано' : 'Выделите вручную'; setTimeout(() => { b.textContent = 'Скопировать запрос'; }, 1600); if (ok) toast('Запрос скопирован — отправьте его @Voidtebot'); });
    target.onchange = () => { const it = items[target.value]; name.value = it?.name || ''; };
    $('#vAttach', el).onclick = safe(async () => {
      err.textContent = '';
      const v = text.value.trim(); if (!v) throw new Error('Вставьте ссылку на отчёт или текст ответа');
      const nm = name.value.trim();
      const body = /^https?:\/\//i.test(v) ? { name: nm, url: v } : { name: nm, text: v };
      $('#vAttach', el).disabled = true;
      try { const r = await api(`/leads/${l.id}/void`, { method: 'POST', body }); toast(r.attached ? `Контакт прикреплён: ${r.attached}` : 'Контакт из Void прикреплён'); close(); openLead(l.id); }
      catch (e) { err.textContent = e.message; $('#vAttach', el).disabled = false; }
    });
    $$('[data-close]', el).forEach(x => x.addEventListener('click', () => history.replaceState(null, '', '#/leads/' + l.id)));
  }, true);
}
async function toBotModal(ids) {
  if (!state.scenarios.length) await loadScenarios();
  const body = ids ? { ids } : { niche: LS.niche || undefined };
  const pv = await api('/leads/to-bot/preview', { method: 'POST', body });
  if (!pv.n) return toast('Некого передавать: у этих компаний нет мобильного номера или они уже у бота', true);
  const s = LS.meta.settings, live = state.scenarios.filter(x => x.status === 'live' && x.type !== 'inbound');
  modal(`<h2>Передать боту ${pv.n} ${pv.n === 1 ? 'компанию' : pv.n < 5 ? 'компании' : 'компаний'}</h2>
    <p class="muted">${esc(pv.names.join(', '))}${pv.more ? ` и ещё ${pv.more}` : ''}</p>
    <div class="note-box">Бот напишет первым с вашего WhatsApp. ${pv.company ? `Общих номеров компаний: ${pv.company}. Там бот узнает, кто отвечает за рекламу, и напишет уже ему. ` : ''}${pv.lpr ? `Личных номеров ЛПР: ${pv.lpr}. Им бот сразу предложит встречу.` : ''}</div>
    <div class="grid g2" style="margin-top:12px">
      <label class="field"><span>Сценарий</span><select id="sc">${live.map(x => `<option value="${x.key}" ${x.key === s.scenario ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Сколько первых сообщений в день</span><input id="dl" type="number" min="1" max="500" value="${s.daily_limit}"><span class="hint">Для личного номера через GREEN-API безопасно 20–30</span></label>
    </div>
    <label class="check" style="margin-top:12px"><input type="checkbox" id="st" checked> Сразу начать рассылку</label>
    <p class="hint" style="margin-top:4px">Без галочки компании просто лягут в базу бота, а рассылку можно запустить позже в «Рассылке»</p>
    <p class="form-error" id="er"></p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="go">Передать</button></div>`,
  (el, close) => {
    const upd = () => { $('#go', el).textContent = $('#st', el).checked ? 'Передать и начать рассылку' : 'Передать в базу'; };
    $('#st', el).onchange = upd; upd();
    $('#go', el).onclick = async () => {
      try {
        const r = await api('/leads/to-bot', { method: 'POST', body: { ...body, start: $('#st', el).checked, scenario: $('#sc', el).value, daily_limit: Number($('#dl', el).value) } });
        close();
        const n = r.added + r.updated;
        toast(r.campaign_name ? `Бот начал рассылку «${r.campaign_name}»: ${n} контактов` : `${n} контактов в базе бота`);
        if (r.skipped_active || r.skipped_optout) toast(`Пропущено: ${r.skipped_active} уже в диалоге, ${r.skipped_optout} просили не писать`);
        loadLeads();
      } catch (e) { $('#er', el).textContent = e.message; }
    };
  });
}

function listModal() {
  modal(`<h2>Свой список компаний</h2>
    <p class="muted">Вставьте названия из таблицы или выгрузки. По строке на компанию: «Название; сайт; телефон». Сайт и телефон можно не указывать</p>
    <label class="field"><span>Ниша</span><select id="ln">${LS.meta.niches.map(n => `<option value="${n.key}" ${n.key === LS.niche ? 'selected' : ''}>${esc(n.title)}</option>`).join('')}</select></label>
    <label class="field" style="margin-top:10px"><span>Компании</span><textarea id="lt" style="min-height:180px" placeholder="BI Group; bi.group; +7 701 736 03 60&#10;Rams Qazaqstan; rams.kz"></textarea></label>
    <p class="form-error" id="er"></p>
    <div class="modal-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="go">Проверить компании</button></div>`,
  (el, close) => {
    $('#go', el).onclick = async () => {
      try { LS.niche = $('#ln', el).value; await startLeadSearch({ niche: LS.niche, list_text: $('#lt', el).value, city: $('#city')?.value }); close(); }
      catch (e) { $('#er', el).textContent = e.message; }
    };
  }, true);
}

// ---------- настройки поиска ----------
async function leadsSettings(box) {
  if (!state.scenarios.length) await loadScenarios();
  const s = await api('/leads/settings');
  const live = state.scenarios.filter(x => x.status === 'live' && x.type !== 'inbound');
  const keyField = (id, label, has, tail, env, help) => `<label class="field"><span>${label}</span>
    <input id="${id}" type="password" autocomplete="off" placeholder="${has ? 'Сохранён ' + esc(tail) + (env ? ' (из файла .env)' : '') : 'Вставьте ключ'}"><span class="hint">${help}</span></label>`;
  box.innerHTML = `<h2>Поиск клиентов</h2>
    <h3 style="margin-top:14px">Откуда брать компании</h3>
    <div class="grid g2">
      ${keyField('k2', 'Ключ 2GIS', s.has_twogis, s.twogis_tail, s.twogis_env, 'Главный источник по Казахстану. Ключ: dev.2gis.com → «Получить ключ»')}
      ${keyField('kg', 'Ключ Google Places', s.has_google, s.google_tail, s.google_env, 'Дополнительный источник. Ключ: console.cloud.google.com → Places API')}
    </div>
    <p class="hint">OpenStreetMap работает всегда и без ключа, но компаний там меньше</p>
    <h3 style="margin-top:18px">Поиск ЛПР в LinkedIn</h3>
    <div class="grid g2">
      ${keyField('kse', 'Ключ SerpAPI', s.has_serpapi, s.serpapi_tail, s.serpapi_env, 'Лучший вариант: отдаёт Google без блокировок. Ключ: serpapi.com → Dashboard. Хватает бесплатных 100 поисков в месяц')}
      ${keyField('kbr', 'Ключ Brave Search', s.has_brave, s.brave_tail, s.brave_env, 'Альтернатива. Ключ: brave.com/search/api, бесплатно 2000 запросов в месяц')}
      ${keyField('kck', 'Ключ Google (Programmable Search)', s.has_cse, s.cse_tail, s.cse_env, 'Свой ключ Google: console.cloud.google.com → Custom Search API')}
      ${keyField('kcx', 'ID поисковика Google (cx)', s.has_cse, s.cse_cx || '', false, 'Там же: programmablesearchengine.google.com → ID поисковика')}
    </div>
    <p class="hint">Без ключей работает бесплатный путь через Bing — находит меньше и с лимитом запросов</p>
    <h3 style="margin-top:18px">Кого не трогать</h3>
    <div class="grid g2">
      <label class="field"><span>Наши клиенты</span><textarea id="exc" style="min-height:90px" placeholder="По одной компании в строке">${esc((s.exclude_clients || []).join('\n'))}</textarea></label>
      <label class="field"><span>Партнёры (ЖК, где стоят экраны)</span><textarea id="exp" style="min-height:90px">${esc((s.exclude_partners || []).join('\n'))}</textarea></label>
    </div>
    <label class="field" style="margin-top:10px"><span>Передавать боту компании класса</span><select id="mg">${[['A', 'только A'], ['B', 'A и B'], ['C', 'все']].map(([k, t]) => `<option value="${k}" ${s.min_grade === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <h3 style="margin-top:18px">Автопилот</h3>
    <label class="check"><input type="checkbox" id="ap" ${s.autopilot ? 'checked' : ''}> Сразу отдавать найденные компании боту и запускать рассылку</label>
    <label class="check"><input type="checkbox" id="fd" ${s.follow_dm ? 'checked' : ''}> Когда бот узнал мобильный ЛПР, сразу писать ЛПР</label>
    <p class="hint">Выключено — вы сами нажимаете «Передать боту» и «Написать ЛПР». Включено — после каждого поиска бот начинает писать первым, без вашей кнопки</p>
    <div class="grid g2" style="margin-top:10px">
      <label class="field"><span>Сценарий для рассылки</span><select id="sc">${live.map(x => `<option value="${x.key}" ${x.key === s.scenario ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Первых сообщений в день</span><input id="dl" type="number" min="1" max="500" value="${s.daily_limit}"></label>
    </div>
    <div class="row" style="margin-top:14px"><button class="btn primary" id="sv">Сохранить</button>${s.has_twogis && !s.twogis_env ? '<button class="btn ghost" id="c2">Удалить ключ 2GIS</button>' : ''}${s.has_google && !s.google_env ? '<button class="btn ghost" id="cg">Удалить ключ Google</button>' : ''}</div>`;
  const lines = v => v.split('\n').map(x => x.trim()).filter(Boolean);
  $('#sv').onclick = safe(async () => {
    const ap = $('#ap').checked;
    if (ap && !s.autopilot && !(await confirmBox('Включить автопилот?', 'После каждого поиска бот сам начнёт писать первым найденным компаниям с вашего WhatsApp, без вашей кнопки. Лимит в день и расписание соблюдаются.', 'Включить'))) return;
    const patch = { exclude_clients: lines($('#exc').value), exclude_partners: lines($('#exp').value), min_grade: $('#mg').value, autopilot: ap, follow_dm: $('#fd').checked, scenario: $('#sc').value, daily_limit: Number($('#dl').value) };
    if ($('#k2').value.trim()) patch.twogis_key = $('#k2').value.trim();
    if ($('#kg').value.trim()) patch.google_key = $('#kg').value.trim();
    if ($('#kse').value.trim()) patch.serpapi_key = $('#kse').value.trim();
    if ($('#kbr').value.trim()) patch.brave_key = $('#kbr').value.trim();
    if ($('#kck').value.trim()) patch.cse_key = $('#kck').value.trim();
    if ($('#kcx').value.trim()) patch.cse_cx = $('#kcx').value.trim();
    await api('/leads/settings', { method: 'PUT', body: patch }); toast('Сохранено'); leadsSettings(box);
  });
  $('#c2')?.addEventListener('click', safe(async () => { await api('/leads/settings', { method: 'PUT', body: { clear_twogis: true } }); leadsSettings(box); }));
  $('#cg')?.addEventListener('click', safe(async () => { await api('/leads/settings', { method: 'PUT', body: { clear_google: true } }); leadsSettings(box); }));
}

// =====================================================================
// СТАРТ
// =====================================================================
const PAGES = { leads: leadsPage, live: livePage, dialogs, scenarios: scenariosPage, kb: kbPage, mailing, meetings, settings: settingsPage,
  overview: livePage, funnel: () => dialogs(), lists: mailing, campaigns: mailing, bot: () => settingsPage(), team: () => settingsPage('team') };
async function boot() {
  try { await refreshStatus(); } catch { return; }
  $('#app').hidden = false;
  await loadScenarios().catch(() => {});
  connectLive();
  if (!location.hash) location.hash = '#/leads'; else route();
  setInterval(safe(refreshStatus), 20000);
}
boot();
