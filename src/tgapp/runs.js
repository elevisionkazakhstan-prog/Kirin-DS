'use strict';
// Общий запуск поиска для Telegram-бота и Mini App: сессия → сообщение → поиск → результат.
const store = require('./store');
const intentLib = require('./intent');
const searchLib = require('./search');
const exporters = require('./export');

// Разбор запроса: сначала DeepSeek (понимает свободную речь, опечатки, раскладку), при сбое — правила.
async function parseIntent(text) {
  const t = String(text || '').trim();
  // ссылка на отчёт Void — не поиск, а прикрепление
  if (/void\.ltd|report\.void/i.test(t)) return { kind: 'void', query: t };
  let rule = null;
  try { rule = intentLib.parse(t); } catch { /* */ }
  // ссылка на сайт — всегда сценарий «все люди компании», LLM тут не нужен
  if (rule && rule.kind === 'site') return rule;
  try {
    const llm = require('./llm');
    if (llm.available()) {
      const smart = await llm.parseIntent(t, rule);
      if (smart) return smart;
    }
  } catch (e) { console.error('[intent] deepseek:', e.message); }
  return rule || intentLib.parse(t);
}

function paramsOf(intent) {
  if (intent.kind === 'company') return { query: intent.query, city: intent.city, limit: intent.limit || 10 };
  if (intent.kind === 'person') return { query: intent.query, city: intent.city, company: intent.company };
  if (intent.kind === 'niche') return { query: intent.query, city: intent.city, limit: intent.limit || 10 };
  if (intent.kind === 'site') return { query: intent.query, name: intent.name || '', city: intent.city || 'Алматы' };
  return { query: intent.query };
}

// Синхронно создаёт поиск и возвращает id; сама работа идёт в фоне (runSearch).
function create(userId, sessionId, text, intent) {
  const sid = store.session(userId, sessionId).id;
  const q = String(text || '').trim();
  store.addMessage(sid, userId, 'user', q, { intent: intent.kind });
  if (!intent || !['site', 'company', 'person', 'niche', 'void'].includes(intent.kind)) {
    store.addMessage(sid, userId, 'assistant', 'Пришлите ссылку на сайт компании — например bi.group — и я найду всех её людей: ФИО, должность и контакты. Можно также компанию, человека или нишу: «BI Group», «Айгуль из Kaspi», «стоматологии Алматы».');
    return { sessionId: sid, searchId: null, reply: 'Напишите компанию, человека или нишу — например «BI Group», «Айгуль из Kaspi» или «стоматологии Алматы». Можно голосом или фото.' };
  }
  const searchId = store.createSearch({ userId, sessionId: sid, kind: intent.kind, query: q, params: paramsOf(intent) });
  store.addMessage(sid, userId, 'assistant', 'Ищу…', { intent: intent.kind, search_id: searchId });
  if (intent.kind === 'void') {
    const title = (String(intent.query).match(/[0-9a-f]{8}-[0-9a-f]{4}/i) || [''])[0];
    store.patchSession(sid, { title: title ? 'Void ' + title.slice(0, 8) : 'Отчёт Void' });
  } else if (!/^Новый поиск$/.test(getSession(sid)?.title || '')) { /* уже названа */ }
  else store.patchSession(sid, { title: q.slice(0, 60) });
  return { sessionId: sid, searchId, reply: null };
}
function getSession(id) { return require('../db').db.prepare('SELECT * FROM tg_sessions WHERE id = ?').get(id); }

async function runSearch(searchId, intentRule) {
  const s = store.getSearch(searchId);
  if (!s) return null;
  try {
    const intent = intentRule || await parseIntent(s.query);
    let result;
    if (s.kind === 'void') result = await voidFromLink(s.query);
    else {
      const params = s.params.query != null ? { ...s.params } : paramsOf(intent);
      result = await searchLib.run({ ...intent, ...params, kind: s.kind }, (msg) => store.progress(searchId, { stage: String(msg).slice(0, 160) }));
    }
    const contacts = result.contacts || [];
    result.contacts = contacts;
    store.finishSearch(searchId, { status: 'done', result });
    return result;
  } catch (e) {
    console.error('[search] error', e && e.stack || e);
    store.finishSearch(searchId, { status: 'error', error: e.message || String(e) });
    return null;
  }
}

async function voidFromLink(text) {
  const url = (String(text).match(/https?:\/\/\S+/) || [])[0] || String(text).trim();
  const leads = require('../leads');
  let raw = '';
  try { raw = await leads.fetchVoidReport(url); } catch { raw = ''; }
  if (!raw) throw new Error('Не открылась ссылка отчёта Void. Проверьте, что ссылка полная и открывается в браузере.');
  let parsed; try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (!parsed) throw new Error('В ссылке нет данных отчёта Void');
  const d = parsed.data || parsed;
  const out = [];
  const profile = d.profile_all || [];
  const names = [], phones = [], emails = [];
  for (const f of profile) for (const v of (f.values || [])) {
    if (f.field === 'Телефон') phones.push(String(v.value || '')); else if (f.field === 'Email') emails.push(String(v.value || '').toLowerCase());
    else if (f.field === 'ФИО' || f.field === 'Имя') names.push(String(v.value || ''));
  }
  const recPhones = new Set(phones.map(p => p.replace(/\D/g, '').slice(-10)));
  const recEmails = new Set(emails);
  const query = String(d.query || '');
  const cleanFio = v => String(v || '').replace(/\b\d{1,2}[.\/]\d{1,2}[.\/]\d{2,4}\b/g, '').replace(/\s+/g, ' ').trim();
  const groups = d.groups || {};
  let records = 0; const workplaces = [], srcs = [];
  for (const [g, grp] of Object.entries(groups)) {
    for (const r of (grp.records || [])) {
      records++; if (g && !srcs.includes(g)) srcs.push(g);
      if (r['Телефон']) { const p = String(r['Телефон']); if (!recPhones.has(p.replace(/\D/g, '').slice(-10))) { recPhones.add(p.replace(/\D/g, '').slice(-10)); phones.push(p); } }
      if (r['Email']) { const e = String(r['Email']).toLowerCase(); if (!recEmails.has(e)) { recEmails.add(e); emails.push(e); } }
      if (r['ФИО']) names.push(cleanFio(r['ФИО']));
      if (r['Имя клиента']) names.push(cleanFio(r['Имя клиента']));
      if (r['Место работы'] && !workplaces.includes(r['Место работы'])) workplaces.push(r['Место работы']);
    }
  }
  const uniq = a => [...new Set(a.map(x => String(x).trim()).filter(Boolean))];
  const nicePhone = p => { const n = String(p).replace(/\D/g, ''); return n.length === 11 && n.startsWith('8') ? '+7 ' + n.slice(1, 4) + ' ' + n.slice(4, 7) + ' ' + n.slice(7, 9) + ' ' + n.slice(9) : String(p).trim(); };
  const ps = uniq(phones), es = uniq(emails), ns = uniq(names).filter(n => /\s/.test(n) && !/^\d/.test(n));
  const company = workplaces[0] || '';
  if (!ps.length && !es.length && !ns.length) throw new Error('В отчёте Void не оказалось ни телефонов, ни email, ни ФИО');
  const firstPhoneType = ps.length ? (ps.some(p => /^(\+?7|8)?\s*\(?(7\d{2}|70\d)\)?/.test(p)) ? 'мобильный' : 'телефон') : '';
  out.push({ company, name: ns[0] || query, position: '', role: 'ЛПР', phone: ps[0] || '', email: es[0] || '', type: firstPhoneType || (es.length ? 'email' : ''), status: 'из отчёта Void', source: url, confidence: 3, website: '' });
  for (let i = 1; i < ps.length; i++) out.push({ company, name: ns[0] || query, position: '', role: 'ЛПР', phone: ps[i], email: es[i] || '', type: firstPhoneType, status: 'из отчёта Void', source: url, confidence: 3, website: '' });
  for (let i = 1; i < es.length; i++) if (!ps[i]) out.push({ company, name: ns[0] || query, position: '', role: 'ЛПР', phone: '', email: es[i], type: 'email', status: 'из отчёта Void', source: url, confidence: 3, website: '' });
  // остальные имена/места работы — справочно в компании
  return { contacts: out, companies: [{ name: company || 'Void', website: '', status: 'отчёт Void', reason: workplaces.slice(1).join('; '), people: ns.length }], void: { records, query, sources: srcs, names: ns, workplaces, url } };
}

function brief(result, limit = 12) {
  const c = (result && result.contacts) || [];
  if (result && result.site) limit = Math.max(limit, 40);
  if (!c.length) return 'Контакты не нашлись. Можно попробовать иначе: указать город, другую формулировку или компанию точнее.';
  const lines = [];
  c.slice(0, limit).forEach((x, i) => {
    lines.push(`${i + 1}. ${x.name || '—'}${x.position ? ', ' + x.position : ''}${x.company ? ' · ' + x.company : ''}`);
    if (x.phone) lines.push(`   📞 ${x.phone}${x.type ? ' (' + x.type + ')' : ''}`);
    if (x.email) lines.push(`   ✉️ ${x.email}`);
    if (x.linkedin) lines.push(`   in ${x.linkedin}`);
    if (x.instagram) lines.push(`   inst ${x.instagram}`);
  });
  if (c.length > limit) lines.push(`…и ещё ${c.length - limit}. Полный список — в приложении.`);
  const need = c.filter(x => x.void_prompt);
  if (need.length) {
    lines.push('', `🔎 Без прямого контакта: ${need.length}. Пробейте через @Voidtebot — скопируйте запрос:`, need[0].void_prompt);
    if (need.length > 1) lines.push(`…запросы для остальных (${need.length - 1}) — в приложении кнопкой «Запрос для Void».`);
  }
  return lines.join('\n');
}

function withPhones(result) { return ((result && result.contacts) || []).filter(x => x.phone).length; }
function withEmails(result) { return ((result && result.contacts) || []).filter(x => x.email).length; }

module.exports = { parseIntent, create, runSearch, brief, export: exporters, withPhones, withEmails, voidFromLink };
