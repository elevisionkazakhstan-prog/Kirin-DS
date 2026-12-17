// «Мозг»: Claude API с принудительным вызовом инструмента respond
const config = require('./config');
const { db, getSetting } = require('./db');
const { buildSystemPrompt, respondTool } = require('./prompt');

function history(contactId, max) {
  const rows = db.prepare('SELECT * FROM (SELECT * FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id').all(contactId, max);
  const turns = [];
  for (const m of rows) {
    if (m.author === 'system') continue;
    const role = m.direction === 'in' ? 'user' : 'assistant';
    const text = m.author === 'human' ? `[написал менеджер] ${m.text}` : m.text;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += '\n' + text;
    else turns.push({ role, content: text });
  }
  if (!turns.length || turns[0].role !== 'user') turns.unshift({ role: 'user', content: '[Начало переписки. Первыми написали мы.]' });
  if (turns[turns.length - 1].role !== 'user') turns.push({ role: 'user', content: '[Клиент пока ничего не ответил на последнее сообщение.]' });
  return turns;
}

function normalizeTurns(list) {
  const turns = [];
  for (const t of list) {
    const role = t.role === 'user' ? 'user' : 'assistant';
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += '\n' + t.content; else turns.push({ role, content: String(t.content) });
  }
  if (!turns.length || turns[0].role !== 'user') turns.unshift({ role: 'user', content: '[Начало переписки. Первыми написали мы.]' });
  if (turns[turns.length - 1].role !== 'user') turns.push({ role: 'user', content: '[Клиент пока ничего не ответил на последнее сообщение.]' });
  return turns;
}

// Первое сообщение, когда у сценария нет шаблона: ИИ пишет его сам по цели и инструкциям
const OPENER_HINT = 'Переписки ещё нет: ты пишешь этому человеку первым. Напиши первое сообщение по цели и инструкциям сценария: поздоровайся, представься, одной фразой скажи, зачем пишешь, и задай один простой вопрос. 1–2 коротких сообщения, без ссылок на прошлую переписку.';
const OPENER_TURN = { role: 'user', content: '[Переписки ещё нет: ты пишешь этому человеку первым.]' };
async function opener({ contact, slots, scenario }) {
  const out = await think({ contact: { ...contact, bot_hint: OPENER_HINT }, slots, scenario, turns: [OPENER_TURN] });
  return { ...out, action: { type: 'none' }, messages: (out.messages || []).filter(m => String(m).trim()).slice(0, 2) };
}

async function think({ contact, slots, scenarioKey, meeting, scenario, turns, noRoute }) {
  const brainCfg = getSetting('brain');
  // turns — готовая переписка (тест сценария без WhatsApp), иначе берём историю из базы
  const msgs = turns ? normalizeTurns(turns) : history(contact.id, brainCfg.max_history || 40);
  const lastClientText = turns ? turns.filter(t => t.role === 'user').slice(-3).map(t => t.content).join(' ') : undefined;
  const system = buildSystemPrompt({ contact, slots, scenarioKey, meeting, scenario, lastClientText, route: !scenario && !turns && !noRoute });
  if (config.mockBrain()) return mockThink(msgs, slots);
  if (config.useOpenAI()) return thinkOpenAI(system, msgs, brainCfg);

  const body = {
    model: brainCfg.model || config.anthropic.model,
    max_tokens: 1200,
    system,
    tools: [respondTool],
    tool_choice: { type: 'tool', name: 'respond' },
    messages: msgs,
  };
  // температуру передаём, только если владелец задал её явно: часть моделей её не принимает
  if (brainCfg.temperature !== '' && brainCfg.temperature != null && !Number.isNaN(Number(brainCfg.temperature))) body.temperature = Number(brainCfg.temperature);

  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, attempt * 1500));
    let res, json;
    try {
      res = await fetch(`${config.anthropic.baseUrl}/v1/messages`, {
        method: 'POST', signal: AbortSignal.timeout(60000),
        headers: { 'x-api-key': config.anthropic.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      json = await res.json().catch(() => ({}));
    } catch (e) { lastErr = new Error('Нет связи с Claude: ' + e.message); continue; }
    if (res.ok) {
      const block = (json.content || []).find(b => b.type === 'tool_use' && b.name === 'respond');
      if (block && block.input && Array.isArray(block.input.messages)) return normalize(block.input);
      lastErr = new Error('Claude не вернул ответ в нужном формате');
      continue;
    }
    lastErr = new Error(`Claude API ${res.status}: ${json.error?.message || 'ошибка'}`);
    // параметр температуры не поддержан моделью — повторяем без него
    if (res.status === 400 && /temperature/i.test(json.error?.message || '') && 'temperature' in body) { delete body.temperature; continue; }
    if (![408, 409, 429, 500, 502, 503, 504, 529].includes(res.status)) break; // 400/401/404 повторять бессмысленно
  }
  throw lastErr;
}

// OpenAI Responses API с принудительным вызовом функции respond (у gpt-5.6 функции с рассуждением работают только здесь).
// Контракт: POST /v1/responses {model, instructions, input:[{role, content}], tools:[{type:'function', name, description, parameters}],
//   tool_choice:{type:'function', name}, reasoning:{effort}} → output[] элемент {type:'function_call', name, arguments(строка JSON)}
async function thinkOpenAI(system, msgs, brainCfg) {
  const model = (brainCfg.model && !/^claude/i.test(brainCfg.model)) ? brainCfg.model : config.openai.model;
  const body = {
    model,
    instructions: system,
    input: msgs.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) })),
    tools: [{ type: 'function', name: respondTool.name, description: respondTool.description, parameters: respondTool.input_schema, strict: false }],
    tool_choice: { type: 'function', name: respondTool.name },
    max_output_tokens: 8000, // с запасом: «размышления» модели тоже считаются в этот лимит
    store: false,
  };
  if (config.openai.effort) body.reasoning = { effort: config.openai.effort };
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, Math.min(attempt, 3) * 1500));
    let res, json;
    try {
      res = await fetch(`${config.openai.baseUrl}/v1/responses`, {
        method: 'POST', signal: AbortSignal.timeout(120000),
        headers: { Authorization: `Bearer ${config.openai.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      json = await res.json().catch(() => ({}));
    } catch (e) { lastErr = new Error('Нет связи с OpenAI: ' + e.message); continue; }
    if (res.ok) {
      const call = (json.output || []).find(o => o.type === 'function_call' && o.name === respondTool.name);
      try { const input = JSON.parse(call.arguments); if (Array.isArray(input.messages)) return normalize(input); } catch { /* ниже */ }
      lastErr = new Error('OpenAI не вернул ответ в нужном формате' + (json.incomplete_details?.reason ? ` (${json.incomplete_details.reason})` : ''));
      if (json.incomplete_details?.reason === 'max_output_tokens') body.max_output_tokens = 16000;
      continue;
    }
    const msg = json.error?.message || 'ошибка';
    lastErr = new Error(`OpenAI API ${res.status}: ${msg}`);
    if (res.status === 400) { // модель не принимает какой-то параметр: убираем его и повторяем
      if (/reasoning/i.test(msg) && 'reasoning' in body) { delete body.reasoning; continue; }
      if (/tool_choice/i.test(msg) && body.tool_choice !== 'required') { body.tool_choice = 'required'; continue; }
      if (/store/i.test(msg) && 'store' in body) { delete body.store; continue; }
    }
    if (![408, 409, 429, 500, 502, 503, 504].includes(res.status)) break;
  }
  throw lastErr;
}

// Приводим ответ модели к ожидаемой форме, чтобы странный ответ не ломал логику
function normalize(o) {
  const out = { ...o };
  out.messages = (o.messages || []).filter(m => typeof m === 'string');
  out.action = o.action && typeof o.action === 'object' && o.action.type ? o.action : { type: 'none' };
  if (out.action.type === 'none') {
    if (o.stage === 'optout') out.action = { type: 'opt_out' };
    else if (o.stage === 'lost') out.action = { type: 'lost', reason: o.action?.reason };
    else if (o.stage === 'nurture') out.action = { type: 'nurture', reason: o.action?.reason };
  }
  out.fields = o.fields && typeof o.fields === 'object' ? o.fields : {};
  return out;

}

// Демо-режим без ключа Claude: простые правила, только чтобы проверить панель и воронку
function mockThink(msgs, slots) {
  const last = msgs[msgs.length - 1].content.toLowerCase();
  const out = { messages: [], stage: 'replied', abc: '', fields: {}, action: { type: 'none' }, summary: '' };
  if (/стоп|не пиши|отпиш|не беспокой/.test(last)) {
    return { ...out, stage: 'optout', messages: ['Понял, больше не пишем. Извините за беспокойство'], action: { type: 'opt_out', reason: 'попросил не писать' } };
  }
  if (/бот|робот|\bии\b|нейросет/.test(last)) {
    out.messages = ['Да, я ИИ-ассистент отдела продаж Elevision', 'Могу ответить сам или подключить менеджера, как удобнее?'];
    return out;
  }
  const chosen = slots.find(s => last.includes(s.label.split(', ')[2]) || last.includes(s.label.split(', ')[0]));
  if (chosen || /давайте|подходит|ок|согласен|можно/.test(last)) {
    const slot = chosen || slots[0];
    if (slot) return { ...out, stage: 'meeting_set', abc: 'A', messages: ['Отлично, записал', `Встреча ${slot.label}, менеджер пришлёт ссылку заранее`], action: { type: 'book_meeting', slot: slot.iso, format: 'online' }, summary: 'Демо: клиент согласился на встречу' };
  }
  if (/дорого|цен|сколько/.test(last)) {
    out.messages = ['Скажу, только посчитать нужно под ваши точки, разброс большой', slots[0] ? `Давайте покажу расчёт за 20 минут онлайн: ${slots[0].label} или ${slots[1]?.label || 'другое время'}?` : 'Подключу менеджера, он посчитает'];
    out.stage = 'qualified';
    return out;
  }
  out.messages = ['Добрый день) подскажите, рекламу для жителей премиальных ЖК сейчас рассматриваете?'];
  return out;
}

// ---------- тест сценария: ИИ играет клиента ----------
// Роли переворачиваем: для модели «user» — это бот Elevision, «assistant» — клиент, которого она играет.
async function playClient({ persona, turns }) {
  const system = `Ты играешь роль клиента в переписке WhatsApp, чтобы проверить отдел продаж. Тебе написала компания Elevision (реклама в лифтах ЖК Алматы).
Кто ты: ${persona || 'владелец небольшого бизнеса в Алматы, занят, к рекламе относишься осторожно'}.
Отвечай как живой человек в мессенджере: коротко, 1–2 предложения, без списков, по-русски, иногда с опечатками. Задавай вопросы, сомневайся, возражай, если это в характере. Не помогай продавцу. Если тебя убедили, соглашайся. Пиши только текст своего сообщения.`;
  const flipped = [];
  for (const t of turns) {
    const role = t.role === 'user' ? 'assistant' : 'user';
    const last = flipped[flipped.length - 1];
    if (last && last.role === role) last.content += '\n' + t.content; else flipped.push({ role, content: String(t.content) });
  }
  if (!flipped.length || flipped[0].role !== 'user') flipped.unshift({ role: 'user', content: '[Тебе пока никто не писал. Напиши первым, как клиент, который увидел номер Elevision.]' });
  if (flipped[flipped.length - 1].role !== 'user') flipped.push({ role: 'user', content: '[Продолжи разговор как клиент.]' });
  if (config.mockBrain()) {
    const pool = ['А сколько это стоит?', 'Интересно, а какие дома?', 'Дорого наверно', 'Скиньте инфу', 'Давайте, завтра в 11 подходит'];
    return pool[turns.filter(t => t.role === 'user').length % pool.length];
  }
  if (config.useOpenAI()) {
    const res = await fetch(`${config.openai.baseUrl}/v1/responses`, {
      method: 'POST', signal: AbortSignal.timeout(90000),
      headers: { Authorization: `Bearer ${config.openai.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.openai.model, instructions: system, input: flipped, max_output_tokens: 4000, store: false, ...(config.openai.effort ? { reasoning: { effort: config.openai.effort } } : {}) }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${j.error?.message || 'ошибка'}`);
    const text = j.output_text || (j.output || []).flatMap(o => o.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('');
    if (!text.trim()) throw new Error('ИИ не вернул ответ клиента');
    return text.trim();
  }
  const res = await fetch(`${config.anthropic.baseUrl}/v1/messages`, {
    method: 'POST', signal: AbortSignal.timeout(60000),
    headers: { 'x-api-key': config.anthropic.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: getSetting('brain').model || config.anthropic.model, max_tokens: 300, system, messages: flipped }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${j.error?.message || 'ошибка'}`);
  return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
}

module.exports = { opener, think, playClient };
