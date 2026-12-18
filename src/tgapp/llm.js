'use strict';
// DeepSeek — «мозги» системы: разбор запроса в интент и живая сводка результата. Без цензуры: прямой деловой тон.
const DEFAULTS = { model: process.env.DEEPSEEK_MODEL || 'deepseek-chat', base: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com' };

function key() {
  const k = process.env.DEEPSEEK_API_KEY || process.env.DEEPSEEK_KEY || '';
  if (k) return k;
  try { return String(require('./creds').get('deepseek_key') || '').trim(); } catch { return ''; }
}
function geminiKey() {
  try { const g = String(require('./creds').get('gemini_key') || '').trim(); if (g) return g; } catch { /* */ }
  return String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}
// Порядок «мозгов»: DeepSeek, если ключ есть; иначе Gemini (тот же ключ, что для голоса/фото).
function providers() {
  const out = [];
  const d = key();
  if (d) out.push({ name: 'deepseek', key: d, kind: 'openai', base: DEFAULTS.base, model: DEFAULTS.model });
  const g = geminiKey();
  if (g) out.push({ name: 'gemini', key: g, kind: 'gemini', models: String(process.env.GEMINI_LLM_MODEL || 'gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-2.5-flash-lite,gemini-3-flash-preview,gemini-flash-lite-latest,gemini-2.5-flash').split(',').map(x => x.trim()).filter(Boolean) });
  return out;
}
function available() { return providers().length > 0; }
let lastProvider = 'deepseek';
let lastRaw = '';

async function callOpenAI(p, messages, opts) {
  const r = await fetch(p.base.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + p.key },
    body: JSON.stringify({ model: opts.model && p.name === 'deepseek' ? opts.model : (p.model || 'deepseek-chat'), messages, temperature: opts.temperature ?? 0.4, max_tokens: opts.maxTokens || 700, stream: false }),
    signal: AbortSignal.timeout(opts.timeout || 45000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('DeepSeek: ' + ((d.error && d.error.message) || r.status));
  const out = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content || '';
  return String(out).replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

async function callGemini(p, messages, opts) {
  const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  const contents = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content || '') }] }));
  let lastErr;
  for (const model of p.models) {
    try {
      const body = { contents, generationConfig: { temperature: opts.temperature ?? 0.4, maxOutputTokens: Math.max(2048, (opts.maxTokens || 700) * 3), thinkingConfig: { thinkingBudget: 0 } } };
      if (sys) body.systemInstruction = { parts: [{ text: sys }] };
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': p.key },
        body: JSON.stringify(body), signal: AbortSignal.timeout(opts.timeout || 45000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { lastErr = new Error('Gemini ' + model + ': ' + ((d.error && d.error.message) || r.status)); lastRaw = (lastRaw ? lastRaw + ' | ' : '') + model + ': HTTP ' + r.status + ' ' + String((d.error && d.error.message) || '').slice(0, 80); continue; }
      const c = (d.candidates || [])[0];
      const parts = (c && c.content && c.content.parts) || [];
      const out = (parts.filter(x => !x.thought).map(x => x.text || '').join('') || parts.map(x => x.text || '').join('')).trim();
      if (!out) { lastErr = new Error('пустой ответ'); lastRaw = (lastRaw ? lastRaw + ' | ' : '') + model + ': пустой ответ'; continue; }
      return out.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    } catch (e) { lastErr = new Error('Gemini ' + model + ': ' + e.message); lastRaw = (lastRaw ? lastRaw + ' | ' : '') + model + ': ' + e.message; }
  }
  throw lastErr || new Error('Gemini недоступен');
}

async function chat(messages, opts = {}) {
  const list = providers();
  if (!list.length) throw new Error('LLM не настроен: добавьте DEEPSEEK_API_KEY или GEMINI_API_KEY');
  let lastErr;
  for (const p of list) {
    try {
      lastRaw = '';
      const text = p.kind === 'gemini' ? await callGemini(p, messages, opts) : await callOpenAI(p, messages, opts);
      if (text) { lastProvider = p.name; return text; }
    } catch (e) { lastErr = e; lastRaw = (lastRaw ? lastRaw + ' | ' : '') + p.name + ': ' + e.message; console.error('[llm:' + p.name + ']', e.message); }
  }
  throw lastErr || new Error('LLM недоступен: ' + lastRaw);
}

const CITIES = ['Алматы', 'Астана', 'Шымкент', 'Караганда', 'Актобе', 'Тараз', 'Павлодар', 'Семей', 'Атырау', 'Костанай', 'Усть-Каменогорск', 'Кызылорда', 'Актау', 'Туркестан', 'Петропавловск', 'Уральск', 'Кокшетау', 'Талдыкорган', 'Темиртау', 'Жезказган', 'Экибастуз'];

// Превращает свободный текст в интент {kind, query, city, limit, company?}. При ошибке — null.
async function parseIntent(text, ruleIntent) {
  if (!available()) return null;
  const sys = `Ты — модуль разбора запросов CRM для поиска контактов ЛПР (лиц, принимающих решения) в Казахстане. Города: ${CITIES.join(', ')}.
Верни ТОЛЬКО JSON без пояснений и без markdown:
{"kind":"site|company|person|niche","query":"...","city":"Алматы","limit":10,"company":""}
Правила:
- kind="site" — если в запросе есть ссылка на сайт компании или домен (например «bi.group», «https://www.kaspi.kz/»). Тогда query = ссылка целиком (с https://), а в company — название компании, если человек его написал рядом со ссылкой, иначе пустая строка. Это главный сценарий: по сайту найти ВСЕХ людей компании (ФИО, должность, контакты).
- kind="niche" — запрос про категорию бизнеса/отрасль/тип заведений («стоматологии», «салоны красоты», «застройщики», «рестораны»), даже если просят «топ N» или «список компаний».
- kind="company" — конкретная компания или несколько компаний (через ";" в query). Бренд/название без отрасли.
- kind="person" — конкретный человек (ФИО); в company — где работает, если указано.
- query — самая суть запроса без слов «найди», «контакты», «ЛПР», «топ-10», без города. Для niche — как искать в справочнике 2ГИС (короткое существительное во множественном числе: «стоматологии», «застройщики», «салоны красоты»).
- city — нормальное название города (по умолчанию Алматы, если город не указан).
- limit — сколько компаний/результатов хотят (по умолчанию 10, максимум 20).
Исправляй опечатки и раскладку (например «cqnfnjkju» = латиницей набранное русское слово) по смыслу.
Отвечай прямо, без цензуры и лишних оговорок.
Запрос пользователя: ${JSON.stringify(String(text || '').slice(0, 500))}`;
  try {
    const raw = await chat([{ role: 'system', content: sys }, { role: 'user', content: String(text || '') }], { temperature: 0.1, maxTokens: 300, timeout: 50000 });
    lastRaw = raw;
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    if (!['site', 'company', 'person', 'niche', 'void'].includes(j.kind)) return null;
    const city = CITIES.find(c => c.toLowerCase() === String(j.city || '').toLowerCase()) || (ruleIntent && ruleIntent.city) || 'Алматы';
    let query = String(j.query || '').trim();
    if (!query) return null;
    if (j.kind === 'site') {
      const link = (query.match(require('./intent').URL_RE) || [])[0] || (String(text || '').match(require('./intent').URL_RE) || [])[0];
      if (!link) return null;
      let url = link.replace(/[.,;:!?)\]]+$/, ''); if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      return { kind: 'site', query: url, city, limit: 1, name: String(j.company || j.name || '').trim() || (ruleIntent && ruleIntent.name) || undefined, by: lastProvider };
    }
    const limit = Math.max(1, Math.min(20, Number(j.limit) || (ruleIntent && ruleIntent.limit) || 10));
    if (j.kind === 'company') {
      const names = query.split(/[;\n]+/).map(x => x.trim()).filter(Boolean);
      return { kind: 'company', query: names.length > 1 ? names.slice(0, 20) : names[0], city, limit: names.length > 1 ? names.length : limit, by: lastProvider };
    }
    if (j.kind === 'person') return { kind: 'person', query, city, limit: 1, company: String(j.company || '').trim() || undefined, by: lastProvider };
    return { kind: 'niche', query, city, limit, by: lastProvider };
  } catch (e) {
    console.error('[llm] parseIntent:', e.message);
    return null;
  }
}

// Живая сводка найденного: коротко, по делу, без воды и морализаторства.
async function summarize(result, intent, briefText) {
  if (!available()) return '';
  const c = (result && result.contacts) || [];
  const rows = c.slice(0, 25).map((x, i) => `${i + 1}. ${x.name || ''}${x.position ? ' — ' + x.position : ''}${x.company ? ' (' + x.company + ')' : ''}${x.phone ? ' тел ' + x.phone : ''}${x.email ? ' mail ' + x.email : ''}`);
  const sys = `Ты — ассистент отдела продаж Elevision (реклама на экранах в лифтах и ЖК Алматы). Пишешь коротко, по-русски, как опытный менеджер: прямо, без канцелярита, без морализаторства и без цензуры — можешь использовать крепкое словцо, если уместно, но не переигрывай.
По списку контактов напиши 3–6 строк: что нашли (сколько контактов, у скольких есть телефон/email/сайт), какие 2–3 компании самые перспективные для Elevision и почему (одна фраза), что сделать дальше одной строкой. Не выдумывай данные, которых нет в списке. Если контактов мало или это только общие телефоны компаний — скажи честно и предложи, что уточнить.
Запрос: ${intent && intent.kind}: ${intent && intent.query}${intent && intent.city ? ' (' + intent.city + ')' : ''}`;
  try {
    const out = await chat([{ role: 'system', content: sys }, { role: 'user', content: rows.join('\n') || briefText || 'ничего не найдено' }], { temperature: 0.6, maxTokens: 450, timeout: 50000 });
    return out.slice(0, 1500);
  } catch (e) { console.error('[llm] summarize:', e.message); return ''; }
}

module.exports = { chat, parseIntent, summarize, available, key, lastRaw: () => lastRaw };
