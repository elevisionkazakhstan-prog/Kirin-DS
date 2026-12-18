/* Telegram Mini App: Контакты ЛПР (vanilla JS) */
(function () {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const initData = tg ? tg.initData : '';
  if (tg) { try { tg.ready(); tg.expand(); } catch (e) {} }

  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const state = { me: null, tab: 'search', sessionId: null, detail: null, search: null, poll: null, selected: new Set(), busy: false, allContacts: [], recognizeBusy: false, lastText: '' };

  function toast(msg, ms) {
    const el = $('#toast'); el.textContent = msg; el.classList.remove('hidden');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.add('hidden'), ms || 2200);
  }
  async function api(path, opts = {}) {
    const headers = Object.assign({ 'X-Telegram-Init-Data': initData }, opts.body ? { 'Content-Type': 'application/json' } : {}, opts.headers || {});
    const res = await fetch(path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();
    if (!res.ok) { const err = new Error(typeof data === 'object' ? (data.error || 'Ошибка ' + res.status) : 'Ошибка ' + res.status); err.status = res.status; err.data = data; throw err; }
    return data;
  }

  // ---------- Вход
  async function boot() {
    try { state.me = await api('/api/me'); }
    catch (e) { $('#view').innerHTML = `<div class="empty"><span class="big-emoji">🔒</span>Не удалось войти.<br>${esc(e.message)}<br><span class="small">Откройте приложение из Telegram-бота.</span></div>`; return; }
    const u = state.me.user;
    if (u.status === 'pending') return renderJoin();
    if (u.status === 'blocked') { $('#view').innerHTML = '<div class="empty"><span class="big-emoji">⛔</span>Доступ закрыт.<br>Напишите руководителю.</div>'; $('#tabs').classList.add('hidden'); return; }
    $('#tabPeople').classList.toggle('hidden', !state.me.owner);
    $('#newSessionBtn').classList.remove('hidden');
    if (state.me.note) toast(state.me.note);
    await openTab('search');
  }

  function renderJoin() {
    $('#tabs').classList.add('hidden');
    $('#view').innerHTML = `
      <div class="card" style="margin-top:24px">
        <h2>Нужен код приглашения</h2>
        <p class="muted small">Доступ к поиску контактов открывает руководитель. Введите код, который он вам прислал.</p>
        <label class="field">Код приглашения<input type="text" id="joinCode" class="code-input" placeholder="a1b2c3d4e5f6" autocomplete="off"></label>
        <button class="btn block" id="joinBtn">Войти</button>
      </div>`;
    $('#joinBtn').onclick = async () => {
      const code = ($('#joinCode').value || '').trim();
      if (!code) return toast('Введите код');
      try { await api('/api/join', { method: 'POST', body: { code } }); toast('Доступ открыт'); await boot(); } catch (e) { toast(e.message); }
    };
  }

  // ---------- Табы
  function openTab(tab, opts = {}) {
    if (state.poll) { clearTimeout(state.poll); state.poll = null; }
    state.tab = tab;
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'search') { if (!opts.keep) state.sessionId = opts.sessionId || null; return renderSearch(); }
    if (tab === 'history') return renderHistory();
    if (tab === 'people') return renderPeople();
    if (tab === 'settings') return renderSettings();
  }
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('.tab'); if (!b) return;
    if (b.dataset.tab === 'search') { state.sessionId = null; state.detail = null; state.search = null; }
    openTab(b.dataset.tab);
  });
  $('#newSessionBtn').onclick = () => { state.sessionId = null; state.detail = null; state.search = null; state.selected.clear(); openTab('search'); };

  // ---------- Поиск
  async function renderSearch() {
    if (!state.sessionId) {
      const sessions = (await api('/api/sessions')).sessions || [];
      const latest = sessions[0];
      if (latest && !state.detail) {
        state.sessionId = latest.id; state.detail = await api('/api/sessions/' + latest.id);
        if (latest.title === 'Новый поиск' && !state.detail.messages.length) state.sessionId = null;
      }
    } else if (!state.detail) {
      try { state.detail = await api('/api/sessions/' + state.sessionId); } catch (e) { state.sessionId = null; state.detail = null; }
    }
    renderSearchView();
    if (state.sessionId) startPollingIfNeeded();
  }

  function startPollingIfNeeded() {
    const searches = state.detail && state.detail.searches || [];
    const running = searches.find(s => s.status === 'running');
    if (!running) return;
    if (state.poll) clearTimeout(state.poll);
    state.poll = setTimeout(async () => {
      try { const r = await api('/api/search/' + running.id); state.search = r.search; patchProgress(r.search); if (r.search.status !== 'running') { await refreshSession(); return; } }
      catch (e) {}
      startPollingIfNeeded();
    }, 1400);
  }
  async function refreshSession() {
    if (!state.sessionId) return;
    state.detail = await api('/api/sessions/' + state.sessionId);
    state.selected.clear();
    renderSearchView();
  }

  function renderSearchView() {
    const view = $('#view');
    const detail = state.detail;
    if (!detail || !state.sessionId) { view.innerHTML = welcomeHtml(); bindWelcome(); return; }
    const messages = detail.messages || [];
    const searches = detail.searches || [];
    const latestSearch = state.search || searches.find(s => s.status === 'running') || searches[0] || null;
    state.search = latestSearch;
    if (latestSearch && latestSearch.result) { state.allContacts = latestSearch.result.contacts || []; }
    else state.allContacts = [];

    let html = '';
    // сообщения: только пользователь + короткие ответы
    messages.forEach(m => {
      if (m.role === 'user') html += `<div class="msg user">${esc(m.text)}</div>`;
      else if (m.role === 'assistant' && m.text && m.text.length < 600) html += `<div class="msg bot plain">${esc(m.text)}</div>`;
    });
    // если сообщений нет (пришли из истории) — показываем запрос
    if (!messages.length && latestSearch) html += `<div class="msg user">${esc(latestSearch.query)}</div>`;
    if (latestSearch) {
      html += `<div id="searchSlot">${searchCardHtml(latestSearch, searches)}</div>`;
    }
    // кнопки быстрых действий
    html += `<div class="chip-row">${['стоматологии Алматы', 'BI Group', 'строительные компании Астана'].map(x => `<button class="chip" data-example="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
    html += `<div class="composer">
      <div class="composer-row">
        <button class="round" id="btnPhoto" title="Фото или скриншот">🖼</button>
        <textarea id="composerInput" rows="1" placeholder="Ссылка на сайт компании или название…" enterkeyhint="send"></textarea>
        <button class="round" id="btnMic" title="Голосовое">🎙</button>
        <button class="round send" id="btnSend" title="Найти">↑</button>
      </div>
      <div class="hint-line" id="composerHint">${state.detail.features && state.detail.features.voice ? 'Можно фото или голосовое' : ''}</div>
    </div>`;
    view.innerHTML = html;
    bindComposer();
    view.querySelectorAll('[data-example]').forEach(b => b.onclick = () => sendText(b.dataset.example));
  }

  function welcomeHtml() {
    const f = state.me.features || {};
    return `<div class="card" style="margin-top:8px">
        <h2>Кого ищем?</h2>
        <p class="muted small" style="margin-top:0">Напишите компанию, конкретного человека или нишу — я найду контакты ЛПР и привяжу телефоны и почты.</p>
        <div class="chips" id="welcomeChips">
          <button class="chip" data-example="BI Group">BI Group</button>
          <button class="chip" data-example="стоматологии Алматы">Стоматологии Алматы</button>
          <button class="chip" data-example="застройщики Астана">Застройщики Астана</button>
          <button class="chip" data-example="клиники Алматы">Клиники Алматы</button>
        </div>
        <div class="divider"></div>
        <div class="row small muted" style="flex-wrap:wrap;gap:6px">
          <span class="pill ${f.gemini ? 'on' : 'off'}">${f.gemini ? 'Голос и фото готовы' : 'Голос и фото — задайте ключ Gemini'}</span>
          <span class="pill ${f.green ? 'on' : 'off'}">${f.green ? 'Рассылка готова' : 'Рассылка — задайте GREEN-API'}</span>
        </div>
      </div>
      <div class="composer">
        <div class="composer-row">
          <button class="round" id="btnPhoto" title="Фото или скриншот">🖼</button>
          <textarea id="composerInput" rows="1" placeholder="Ссылка на сайт компании или название…" enterkeyhint="send"></textarea>
          <button class="round" id="btnMic" title="Голосовое">🎙</button>
          <button class="round send" id="btnSend" title="Найти">↑</button>
        </div>
        <div class="hint-line">${f.voice ? 'Можно фото или голосовое' : ''}</div>
      </div>`;
  }
  function bindWelcome() { bindComposer(); document.querySelectorAll('[data-example]').forEach(b => b.onclick = () => sendText(b.dataset.example)); }

  function searchCardHtml(s, searches) {
    if (!s) return '';
    if (s.status === 'running') {
      const p = s.progress || {};
      return `<div class="card"><div class="progress"><span class="spinner"></span><span>${esc(p.stage || 'Ищу…')}${p.done != null && p.total ? ' · ' + p.done + '/' + p.total : ''}</span></div></div>`;
    }
    if (s.status === 'error' || s.status === 'failed') {
      return `<div class="card"><div class="row between"><span>Не получилось: ${esc(s.error || 'поиск не удался')}</span><button class="btn ghost sm" id="retryBtn">Повторить</button></div></div>`;
    }
    const result = s.result || {};
    const contacts = result.contacts || [];
    state.allContacts = contacts;
    const meta = result.meta || {};
    const phones = contacts.filter(c => c.phone).length;
    const emails = contacts.filter(c => c.email).length;
    if (!contacts.length) {
      return `<div class="card"><div class="row between"><div><h3>${esc(s.query)}</h3><div class="muted small">Контакты не найдены. ${esc(meta.summary || '')}</div></div><button class="btn ghost sm" id="retryBtn">Повторить</button></div></div>`;
    }
    const visible = contacts.slice(0, contactLimit());
    const items = visible.map((c, i) => contactHtml(c, i)).join('');
    return `<div class="result-head"><div class="row" style="gap:6px"><span class="badge ok">${contacts.length} контактов</span><span class="badge">📞 ${phones}</span><span class="badge">✉ ${emails}</span>${contacts.filter(c => c.void_prompt).length ? `<span class="badge">🔎 Void: ${contacts.filter(c => c.void_prompt).length}</span>` : ''}</div>
      <button class="btn subtle sm" id="selectAllBtn">${state.selected.size === contacts.length && contacts.length ? 'Снять' : 'Выбрать все'}</button></div>
      <div class="card">${items}
        ${contacts.length > visible.length ? `<div class="center" style="margin-top:10px"><button class="btn subtle sm" id="moreBtn">Показать ещё ${Math.min(20, contacts.length - visible.length)}</button></div>` : ''}
      </div>
      <div class="chips" style="padding:2px 0 4px">
        <button class="btn ghost sm" id="btnXlsx">Excel</button>
        <button class="btn ghost sm" id="btnTxt">TXT</button>
        <button class="btn sm" id="btnMail">Рассылка в WhatsApp${state.selected.size ? ' (' + state.selected.size + ')' : ''}</button>
      </div>`;
  }
  let contactLimit = () => 8;
  function contactHtml(c, i) {
    const on = state.selected.has(i);
    const phoneLink = c.phone ? `<span class="ph">📞 ${esc(c.phone)}</span>` : '';
    return `<div class="contact">
      <button class="check ${on ? 'on' : ''}" data-i="${i}">✓</button>
      <div class="grow">
        <div class="c-name">${esc(c.name || c.company || 'Без имени')}</div>
        <div class="c-sub">${[c.position, c.company && c.name ? c.company : '', c.type].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="c-lines">
          ${phoneLink}
          ${c.email ? `<span class="em"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></span>` : ''}
          ${c.source ? `<span class="muted small">${esc(c.source)}</span>` : ''}
        </div>
        ${c.void_prompt ? `<button class="btn ghost sm void-one" data-i="${i}">🔎 Запрос в Void</button>` : ''}
      </div>
    </div>`;
  }

  function patchProgress(s) {
    const slot = $('#searchSlot'); if (!slot) return;
    const searches = (state.detail && state.detail.searches) || [];
    slot.innerHTML = searchCardHtml(s, searches);
    bindSearchActions();
  }

  function bindSearchActions() {
    const s = state.search; if (!s) return;
    const retry = $('#retryBtn'); if (retry) retry.onclick = async () => { await api('/api/search/' + s.id + '/retry', { method: 'POST' }); state.search = { ...s, status: 'running', progress: { stage: 'Повторяю поиск' } }; patchProgress(state.search); startPollingIfNeeded(); };
    const more = $('#moreBtn'); if (more) more.onclick = () => { contactLimit = () => contactLimit() + 20; patchProgress(s); };
    const selAll = $('#selectAllBtn'); if (selAll) selAll.onclick = () => { const n = (s.result.contacts || []).length; if (state.selected.size === n) state.selected.clear(); else for (let i = 0; i < n; i++) state.selected.add(i); patchProgress(s); };
    document.querySelectorAll('.check').forEach(b => b.onclick = () => { const i = Number(b.dataset.i); if (state.selected.has(i)) state.selected.delete(i); else state.selected.add(i); patchProgress(s); });
    const xlsx = $('#btnXlsx'); if (xlsx) xlsx.onclick = () => downloadExport('xlsx');
    const txt = $('#btnTxt'); if (txt) txt.onclick = () => downloadExport('txt');
    const mail = $('#btnMail'); if (mail) mail.onclick = () => openMailSheet();
    document.querySelectorAll('.void-one').forEach(b => b.onclick = async () => {
      const c = (state.allContacts || [])[Number(b.dataset.i)]; if (!c || !c.void_prompt) return;
      try { await navigator.clipboard.writeText(c.void_prompt); } catch (e) {
        const ta = document.createElement('textarea'); ta.value = c.void_prompt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (x) {} ta.remove();
      }
      toast('Запрос скопирован. Вставьте его в @Voidtebot, а ссылку на отчёт пришлите в чат бота', 4000);
      try { if (tg && tg.openTelegramLink) tg.openTelegramLink('https://t.me/Voidtebot'); else window.open('https://t.me/Voidtebot', '_blank'); } catch (e) {}
    });
  }
  async function downloadExport(fmt) {
    const s = state.search; if (!s) return;
    const ids = state.selected.size ? '?format=' + fmt + '&ids=' + [...state.selected].sort((a, b) => a - b).join(',') : '?format=' + fmt;
    try {
      toast('Готовлю файл…', 1000);
      const res = await fetch('/api/search/' + s.id + '/export' + ids, { headers: { 'X-Telegram-Init-Data': initData } });
      if (!res.ok) throw new Error('Не удалось выгрузить');
      const blob = await res.blob();
      const name = `contacts-${(s.query || 'поиск').replace(/[^\wа-яё]+/gi, '-').slice(0, 30)}.${fmt}`;
      if (tg && tg.downloadFile) { /* Telegram Desktop */ const reader = new FileReader(); reader.onload = () => { try { tg.downloadFile({ url: reader.result, file_name: name }, () => {}); } catch (e) {} }; reader.readAsDataURL(blob); }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      toast('Файл готов: ' + name);
    } catch (e) { toast(e.message); }
  }

  function bindComposer() {
    const input = $('#composerInput'); if (!input) return;
    const auto = () => { input.style.height = 'auto'; input.style.height = Math.min(110, input.scrollHeight) + 'px'; };
    input.addEventListener('input', auto);
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(input.value); } });
    $('#btnSend').onclick = () => sendText(input.value);
    $('#btnMic').onclick = recordVoice;
    $('#btnPhoto').onclick = pickPhoto;
    bindSearchActions();
  }

  async function sendText(raw) {
    const text = String(raw || '').trim(); if (!text || state.busy) return;
    state.busy = true; state.lastText = text;
    const input = $('#composerInput'); if (input) input.value = '';
    try {
      const out = await api('/api/messages', { method: 'POST', body: { text, session_id: state.sessionId } });
      state.sessionId = out.sessionId || state.sessionId;
      state.selected.clear(); contactLimit = () => 8;
      if (out.searchId) state.search = { id: out.searchId, query: text, status: 'running', progress: { stage: 'Начинаю поиск' }, result: null };
      await refreshSession();
    } catch (e) {
      if (e.status === 403 && e.data && e.data.code === 'pending') return boot();
      toast(e.message);
    } finally { state.busy = false; }
  }

  // голос
  let recorder = null, recChunks = [];
  async function recordVoice() {
    if (state.recognizeBusy) return;
    const f = (state.detail && state.detail.features) || state.me.features || {};
    if (!f.gemini) return toast('Голос недоступен: руководитель ещё не задал ключ Gemini');
    if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('Запись не поддерживается на этом устройстве');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recChunks = []; recorder = new MediaRecorder(stream);
      recorder.ondataavailable = e => { if (e.data && e.data.size) recChunks.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const btn = $('#btnMic'); if (btn) btn.textContent = '…';
        const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/ogg' });
        if (blob.size < 800) { toast('Слишком короткая запись'); if (btn) btn.textContent = '🎙'; return; }
        state.recognizeBusy = true;
        try {
          const b64 = await blobToBase64(blob);
          const r = await api('/api/recognize', { method: 'POST', body: { kind: 'voice', mime: blob.type || 'audio/ogg', data: b64 } });
          if (btn) btn.textContent = '🎙';
          if (r.text) { toast('Распознано: ' + r.text.slice(0, 60), 1600); await sendText(r.text); } else toast('Не расслышал, попробуйте ещё раз');
        } catch (e) { toast(e.message); if (btn) btn.textContent = '🎙'; }
        finally { state.recognizeBusy = false; recorder = null; }
      };
      recorder.start(); const btn = $('#btnMic'); if (btn) btn.textContent = '⏹'; toast('Запись… нажмите ещё раз, чтобы отправить', 2500);
    } catch (e) { toast('Нет доступа к микрофону'); }
  }

  // фото
  function pickPhoto() {
    const f = (state.detail && state.detail.features) || state.me.features || {};
    if (!f.gemini) return toast('Фото недоступно: руководитель ещё не задал ключ Gemini');
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = async () => {
      const file = inp.files && inp.files[0]; if (!file) return;
      const btn = $('#btnPhoto'); if (btn) btn.textContent = '…';
      state.recognizeBusy = true;
      try {
        const dataUrl = await imageToJpeg(file, 1600);
        const r = await api('/api/recognize', { method: 'POST', body: { kind: 'image', mime: 'image/jpeg', data: dataUrl } });
        if (btn) btn.textContent = '🖼';
        if (r.text) { const lines = r.text.split(/\n+/).map(x => x.trim()).filter(Boolean); const q = lines.length > 1 && !/компан|список/i.test(r.text) ? 'найди компании: ' + lines.slice(0, 10).join(', ') : r.text; toast('С фото: ' + r.text.slice(0, 50), 1500); await sendText(q); }
        else toast('Текст на фото не найден');
      } catch (e) { toast(e.message); if (btn) btn.textContent = '🖼'; }
      finally { state.recognizeBusy = false; }
    };
    inp.click();
  }
  function blobToBase64(blob) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); }); }
  function imageToJpeg(file, maxSide) {
    return new Promise((res, rej) => {
      const img = new Image(); img.onload = () => {
        const k = Math.min(1, maxSide / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.86));
      }; img.onerror = () => rej(new Error('Не удалось открыть фото')); img.src = URL.createObjectURL(file);
    });
  }

  // ---------- Рассылка
  function openMailSheet() {
    const s = state.search; if (!s || !s.result) return;
    const contacts = s.result.contacts || [];
    const ids = state.selected.size ? [...state.selected] : contacts.map((_, i) => i);
    const withPhone = ids.filter(i => contacts[i] && contacts[i].phone);
    const template = 'Здравствуйте, {name}! Меня зовут [имя], реклама Elevision Media. У нас размещение на экранах в лифтах ЖК Алматы. Удобно обсудить коротко?';
    const sheet = document.createElement('div'); sheet.className = 'sheet';
    sheet.innerHTML = `<div class="sheet-inner">
      <div class="sheet-title">Рассылка в WhatsApp</div>
      <p class="muted small" style="margin-top:0">Сообщение уйдёт на ${withPhone.length} телефон(ов) через GREEN-API. Телефоны без номера пропустятся. Плейсхолдеры: {name} — имя, {company} — компания, {position} — должность.</p>
      <label class="field">Текст сообщения<textarea id="mailText" rows="5">${esc(template)}</textarea></label>
      <div class="row" style="gap:8px">
        <button class="btn ghost" id="mailPreview" style="flex:1">Проверить</button>
        <button class="btn" id="mailSend" style="flex:1">Отправить</button>
      </div>
      <div id="mailLog" style="margin-top:10px"></div>
      <button class="btn subtle block" id="mailClose" style="margin-top:6px">Закрыть</button>
    </div>`;
    document.body.appendChild(sheet);
    const close = () => sheet.remove();
    $('#mailClose', sheet).onclick = close; sheet.onclick = e => { if (e.target === sheet) close(); };
    const idsStr = ids.join(',');
    $('#mailPreview', sheet).onclick = async () => {
      try {
        const r = await api('/api/search/' + s.id + '/mail', { method: 'POST', body: { text: $('#mailText', sheet).value, ids, dryRun: true } });
        $('#mailLog', sheet).innerHTML = `<div class="card tight"><div class="small muted" style="margin-bottom:6px">Примеры (${r.total} номеров, ${r.ready ? 'GREEN-API готов' : 'GREEN-API не настроен'}):</div>${r.preview.map(p => `<div class="mail-item"><b>${esc(p.name || p.phone)}</b> · ${esc(p.phone)}<br>${esc(p.text).slice(0, 160)}</div>`).join('')}</div>`;
      } catch (e) { $('#mailLog', sheet).innerHTML = `<div class="small" style="color:var(--danger)">${esc(e.message)}</div>`; }
    };
    $('#mailSend', sheet).onclick = async () => {
      const btn = $('#mailSend', sheet); btn.disabled = true; btn.textContent = 'Отправляю…';
      try {
        const r = await api('/api/search/' + s.id + '/mail', { method: 'POST', body: { text: $('#mailText', sheet).value, ids } });
        $('#mailLog', sheet).innerHTML = `<div class="card tight small">Отправлено: <b>${r.sent}</b>, не дошло: <b>${r.failed}</b>${r.failed ? '<br>' + r.log.filter(x => !x.ok).slice(0, 5).map(x => esc(x.phone + ' — ' + x.error)).join('<br>') : ''}</div>`;
        btn.textContent = 'Отправлено';
      } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Отправить'; $('#mailLog', sheet).innerHTML = `<div class="small" style="color:var(--danger)">${esc(e.message)}</div>`; }
    };
  }

  // ---------- История
  async function renderHistory() {
    const view = $('#view');
    view.innerHTML = '<div class="progress"><span class="spinner"></span>Загружаю…</div>';
    try {
      const sessions = (await api('/api/sessions')).sessions || [];
      const active = sessions.filter(s => s.searches > 0 || s.title !== 'Новый поиск');
      view.innerHTML = `<h2>Сессии</h2>` + (active.length ? active.map(s => `<button class="list-item" data-sid="${esc(s.id)}">
          <div class="grow"><div class="t ellipsis">${esc(s.title || 'Без названия')}</div><div class="s">${esc((s.updated_at || '').slice(0, 16).replace('T', ' '))} · поисков: ${s.searches}</div></div>
          <span class="muted">›</span></button>`).join('') : '<div class="empty"><span class="big-emoji">🗂</span>Пока пусто. Задайте первый запрос в поиске.</div>');
      view.querySelectorAll('[data-sid]').forEach(b => b.onclick = () => { state.sessionId = b.dataset.sid; state.detail = null; state.search = null; state.selected.clear(); openTab('search', { keep: true }); });
    } catch (e) { view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }

  // ---------- Люди (руководитель)
  async function renderPeople() {
    const view = $('#view');
    view.innerHTML = '<div class="progress"><span class="spinner"></span>Загружаю…</div>';
    try {
      const data = await api('/api/users');
      const users = data.users || [];
      const inv = (data.invites || []).filter(i => !i.used_by);
      view.innerHTML = `<h2>Доступы</h2>
        <div class="card">
          <div class="row" style="gap:8px">
            <input type="text" id="inviteNote" placeholder="Кому: имя или отдел" class="grow">
            <button class="btn sm" id="inviteBtn">Пригласить</button>
          </div>
          <div id="inviteOut"></div>
        </div>
        ${users.map(u => `<div class="card tight">
          <div class="row between">
            <div class="grow"><div class="t ellipsis">${esc(u.name || 'Без имени')} ${u.username ? '<span class="muted small">@' + esc(u.username) + '</span>' : ''}</div>
            <div class="s muted small">${u.role === 'owner' ? 'руководитель' : u.status === 'active' ? 'доступ открыт' : u.status === 'pending' ? 'ждёт доступ' : 'заблокирован'} · был(а) ${esc((u.last_seen || '').slice(0, 16).replace('T', ' '))}</div></div>
            ${u.role === 'owner' ? '' : `<button class="btn ${u.status === 'active' ? 'danger' : ''} ghost sm" data-uid="${u.id}" data-to="${u.status === 'active' ? 'blocked' : 'active'}">${u.status === 'active' ? 'Закрыть' : 'Открыть'}</button>`}
          </div></div>`).join('')}
        <div class="divider"></div>
        <h3>Ожидают активации</h3>
        <div class="muted small">Арендуйте код приглашения — при входе в бота доступ откроется сам.</div>
        <div class="card" style="margin-top:8px" id="pendingBox">${users.filter(u => u.status === 'pending').map(u => `<div class="row between" style="padding:4px 0"><span>${esc(u.name)} ${u.username ? '<span class="muted small">@' + esc(u.username) + '</span>' : ''}</span><button class="btn sm" data-uid="${u.id}" data-to="active">Открыть</button></div>`).join('') || '<span class="muted small">Никого</span>'}</div>`;
      $('#inviteBtn').onclick = async () => {
        const note = ($('#inviteNote').value || '').trim();
        try {
          const r = await api('/api/invites', { method: 'POST', body: { note } });
          $('#inviteOut').innerHTML = `<div class="card tight small" style="margin-top:8px">Ссылка приглашения:<br><a class="link" href="${esc(r.link || '')}" target="_blank">${esc(r.link || r.code)}</a><br><span class="muted">Код: ${esc(r.code)} · одноразовый</span></div>`;
        } catch (e) { toast(e.message); }
      };
      view.querySelectorAll('[data-uid]').forEach(b => b.onclick = async () => {
        try { await api('/api/users/' + b.dataset.uid + '/status', { method: 'POST', body: { status: b.dataset.to } }); renderPeople(); } catch (e) { toast(e.message); }
      });
    } catch (e) { view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }

  // ---------- Настройки
  async function renderSettings() {
    const view = $('#view');
    view.innerHTML = '<div class="progress"><span class="spinner"></span>Загружаю…</div>';
    try {
      const data = await api('/api/settings');
      const s = data.settings || {}; const f = data.features || {};
      const owner = state.me.owner;
      view.innerHTML = `<h2>Настройки</h2>
        <div class="card">
          <div class="row" style="flex-wrap:wrap;gap:6px">
            <span class="pill ${f.voice ? 'on' : 'off'}">Распознавание: ${f.voice ? 'готово' : 'не настроено'}</span>
            <span class="pill ${f.green ? 'on' : 'off'}">WhatsApp: ${f.green ? 'готово' : 'не настроено'}</span>
          </div>
        </div>
        ${owner ? `<div class="card" style="margin-top:10px">
          <h3>Ключи (видны только руководителю)</h3>
          <label class="field">Gemini API ключ для голоса и фото${s.geminiMask ? ' <span class="tag">сохранён: ' + esc(s.geminiMask) + '</span>' : ''}<input type="password" id="setGemini" placeholder="AIza…" autocomplete="off"></label>
          <label class="field">DeepSeek API ключ (мозги: разбор запросов и сводки)${s.deepseekMask ? ' <span class="tag">сохранён: ' + esc(s.deepseekMask) + '</span>' : ''}<input type="password" id="setDeepseek" placeholder="sk-…" autocomplete="off"></label>
          <label class="field">GREEN-API idInstance${s.greenId ? ' <span class="tag">' + esc(s.greenId) + '</span>' : ''}<input type="text" id="setGreenId" placeholder="1101000001" autocomplete="off"></label>
          <label class="field">GREEN-API ApiTokenInstance${s.greenMask ? ' <span class="tag">сохранён: ' + esc(s.greenMask) + '</span>' : ''}<input type="password" id="setGreenToken" placeholder="токен" autocomplete="off"></label>
          <button class="btn block" id="saveSettings">Сохранить</button>
          <div class="muted small" style="margin-top:8px">Голос/фото: ключ Gemini с aistudio.google.com → Get API key. Рассылка: GREEN-API → инстанс → idInstance и ApiTokenInstance. Ключи хранятся в базе на сервере.</div>
        </div>` : `<div class="card" style="margin-top:10px"><div class="small muted">Ключи меняет руководитель. Вам нужно только открыть приложение из бота — вход автоматический.</div></div>`}
        <div class="card" style="margin-top:10px">
          <h3>Как пользоваться</h3>
          <div class="small muted" style="display:flex;flex-direction:column;gap:6px">
            <div>1. Напишите компанию, человека или нишу — текстом, голосом или фото.</div>
            <div>2. Получите список ЛПР: имя, должность, телефон, email.</div>
            <div>3. Скачайте в Excel или TXT либо выберите контакты и запустите рассылку.</div>
            <div>4. История и память сессий — во вкладке «История».</div>
          </div>
        </div>`;
      const save = $('#saveSettings'); if (save) save.onclick = async () => {
        const body = {};
        const g = ($('#setGemini').value || '').trim(); if (g) body.gemini_key = g;
        const ds = ($('#setDeepseek').value || '').trim(); if (ds) body.deepseek_key = ds;
        const gid = ($('#setGreenId').value || '').trim(); if (gid) body.green_id = gid;
        const gt = ($('#setGreenToken').value || '').trim(); if (gt) body.green_token = gt;
        if (!Object.keys(body).length) return toast('Введите хотя бы одно значение');
        try { await api('/api/settings', { method: 'POST', body }); toast('Сохранено'); renderSettings(); } catch (e) { toast(e.message); }
      };
    } catch (e) { view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }

  boot();
})();
