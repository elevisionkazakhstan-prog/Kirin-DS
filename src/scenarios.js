// Сценарии разговора: шаги скрипта продаж, первое сообщение (холодная рассылка) и дожимы.
// Хранятся в базе и редактируются в панели («Сценарии»). Каждое сохранение пишет версию в историю.
const { db, getSetting, emitChange } = require('./db');
const defaults = require('./knowledge');

db.exec(`
CREATE TABLE IF NOT EXISTS scenarios (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  goal TEXT DEFAULT '',
  first_message TEXT DEFAULT '',      -- холодное первое сообщение; переменные {имя} {компания}
  followups TEXT DEFAULT '[]',        -- [{day, text}] если молчит
  steps TEXT DEFAULT '[]',            -- [{title, goal, say, next_when}]
  notes TEXT DEFAULT '',              -- особенности сценария
  sort INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS scenario_history (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

// миграция: черновик и статус (черновик тестируют, потом «Одобрить» — и он в работе)
// версия 2.1: тип сценария, мастер-промпт, шаблоны сообщений, дожим молчащих
const NEW_COLS = [['draft', 'TEXT'], ['status', "TEXT DEFAULT 'live'"], ['approved_at', 'TEXT'],
  ['type', "TEXT DEFAULT 'universal'"], ['master', 'TEXT'], ['templates', "TEXT DEFAULT '[]'"], ['silence', 'TEXT'],
  ['tpl_on', 'INTEGER DEFAULT 0']]; // 2.2: сценарий = цель + инструкции + шаблоны (вкл/выкл)
const added = [];
for (const [col, def] of NEW_COLS) {
  if (!db.prepare('PRAGMA table_info(scenarios)').all().some(c => c.name === col)) { db.exec(`ALTER TABLE scenarios ADD COLUMN ${col} ${def}`); added.push(col); }
}
db.exec(`CREATE TABLE IF NOT EXISTS scenario_files (
  id INTEGER PRIMARY KEY, scenario TEXT NOT NULL, file TEXT NOT NULL, title TEXT, note TEXT, kind TEXT, size INTEGER, doc_id INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
)`);
const TYPES = { inbound: 'Входящий', outbound: 'Исходящий', universal: 'Универсальный' };
const DEFAULT_SILENCE = { hours: 24, max: 2 };
const LEARN_SALES = 'Чем занимается компания и кто клиенты; решает ли собеседник по рекламе (если нет — контакт того, кто решает); где точки продаж; какую задачу решают рекламой; когда планируют рекламу.';
function masterFrom(sc, steps) {
  return {
    goal: sc.goal || '',
    learn: sc.key === 'sales' || !sc.key ? LEARN_SALES : 'Роль собеседника и кто принимает решение; интерес к предложению; удобное время для встречи.',
    how: (steps || []).map((st, i) => `${i + 1}) ${st.title}. ${st.goal}${st.say ? ` Пример: «${st.say}»` : ''}${st.next_when ? ` Дальше, когда: ${st.next_when}` : ''}`).join('\n'),
    format: 'Короткие сообщения по 1–2 предложения, один вопрос за раз, на «вы». Встречу предлагай с двумя конкретными временами.',
    extra: sc.notes || '',
  };
}

const tplText = key => {
  const t = (getSetting('templates') || []).find(x => x.key === key) || defaults.settings.templates.find(x => x.key === key);
  if (!t) return '';
  return t.text.replace(/\{\{(\d+)\}\}/g, (_, i) => ({ name: '{имя}', company: '{компания}', when: '{когда}' }[t.params[i - 1]] || ''));
};

const SALES_STEPS = [
  { title: 'Контакт', goal: 'Поздороваться, представиться, одной фразой сказать зачем пишем и попросить помочь.',
    say: 'Здравствуйте! Меня зовут Асхат, я ассистент компании Elevision. Хотим предложить вам показывать рекламу премиальной аудитории Алматы. Подскажите, пожалуйста, с кем это можно обсудить?',
    next_when: 'Человек ответил и не отказался. Если мы писали первыми, этот шаг уже сделан.' },
  { title: 'Кто он', goal: 'Узнать, чем занимается компания и какая у человека роль. Один вопрос за раз.',
    say: 'Подскажите, чем занимается ваша компания? Рекламой у вас занимаетесь вы?',
    next_when: 'Знаем сферу и что он решает по рекламе. Если не решает: попросить контакт того, кто решает.' },
  { title: 'Показать формат', goal: 'Отправить видео или фото из файлов и короткую визитку: 20 объектов (Legenda, Central Avenue, Samal Tower, 4YOU, Koktobe City), 140 лифтов, около 15 тысяч показов в день, от 1 135 ₸ в сутки за лифт, кабинет с показами.',
    say: 'Вот как это выглядит в лифте. Ролик идёт на дверях со звуком, пока люди едут, а показы видно в кабинете по каждому дому',
    next_when: 'Формат показан (2 коротких сообщения, не список).' },
  { title: 'Три «да»', goal: 'По очереди задать вопросы, на которые естественно ответить «да». Каждый следующий только после ответа.',
    say: 'Как думаете, в таких домах живёт ваша целевая аудитория? / Если эти люди будут каждый день видеть вашу рекламу, это поможет продажам? / Показать, сколько это стоит для ваших адресов?',
    next_when: 'Получили согласие. Если на первый вопрос «нет»: уточнить, кто его клиенты; если правда не подходит, честно закончить.' },
  { title: 'Боль', goal: 'Один-два вопроса о задаче, не допрос. Дать один довод под его задачу его же словами.',
    say: 'Какую задачу сейчас решаете рекламой? Что уже пробовали, как результат?',
    next_when: 'Понятна задача клиента.' },
  { title: 'Встреча', goal: 'Предложить встречу с менеджером 15–20 минут: покажем ролик в лифте и посчитаем показы и цену под его адреса. Всегда два конкретных времени из свободных слотов. До трёх попыток, каждая с новым доводом.',
    say: 'Давайте покажу расчёт под ваши адреса, это 20 минут онлайн. Завтра в 11:00 или в пятницу в 15:00?',
    next_when: 'Клиент выбрал время: book_meeting и подтвердить одним сообщением.' },
];

const SHORT_STEPS = (pitch, offer) => [
  { title: 'Контакт', goal: 'Поздороваться, представиться, коротко сказать зачем пишем.', say: '', next_when: 'Человек ответил.' },
  { title: 'Кто он', goal: 'Узнать роль человека и кто принимает решение.', say: '', next_when: 'Знаем, решает ли он.' },
  { title: 'Выгода', goal: pitch, say: '', next_when: 'Есть интерес.' },
  { title: 'Встреча', goal: offer + ' Два конкретных времени из свободных слотов.', say: '', next_when: 'Клиент выбрал время: book_meeting.' },
];

function seed() {
  if (db.prepare('SELECT COUNT(*) n FROM scenarios').get().n) return;
  const old = getSetting('scenario_texts') || defaults.scenarios;
  const rows = [
    { key: 'sales', steps: SALES_STEPS, first: 'cold_1', follow: [[2, 'cold_2'], [5, 'cold_3'], [12, 'cold_4']] },
    { key: 'partners', steps: SHORT_STEPS('Выгода партнёра: новый формат для их клиентов, измеримость, комиссия по договору (размер обсуждает менеджер).', 'Предложить встречу о партнёрстве.'), first: 'partners_1', follow: [[3, 'cold_3'], [10, 'cold_4']] },
    { key: 'zhk', steps: SHORT_STEPS('Выгода ЖК: доход от рекламы, полезный контент для жителей, установка без затрат. Размер дохода не называть.', 'Предложить встречу о бесплатной установке.'), first: 'zhk_1', follow: [[4, 'cold_4']] },
    { key: 'revive', steps: SHORT_STEPS('Новый повод: новые ЖК в сети, новые отчёты по аудитории. Спросить про текущие планы.', 'Предложить короткую встречу с расчётом.'), first: 'revive_1', follow: [[5, 'cold_3']] },
  ];
  rows.forEach((r, i) => {
    const sc = old[r.key] || defaults.scenarios[r.key] || {};
    db.prepare(`INSERT INTO scenarios(key, name, goal, first_message, followups, steps, notes, sort) VALUES(?,?,?,?,?,?,?,?)`)
      .run(r.key, sc.name || r.key, sc.goal || '', tplText(r.first), JSON.stringify(r.follow.map(([day, k]) => ({ day, text: tplText(k) }))), JSON.stringify(r.steps), sc.notes || '', i);
  });
}
seed();
// заполняем мастер-промпт для сценариев из прошлых версий
for (const r of db.prepare('SELECT * FROM scenarios WHERE master IS NULL').all()) {
  const steps = JSON.parse(r.steps || '[]');
  db.prepare('UPDATE scenarios SET master = ?, type = ?, silence = ? WHERE key = ?')
    .run(JSON.stringify(masterFrom(r, steps)), r.key === 'sales' ? 'universal' : 'outbound', JSON.stringify(DEFAULT_SILENCE), r.key);
}

// 2.2: всё в три пункта. Мастер-промпт из 5 полей склеивается в «Инструкции», первое сообщение становится шаблоном №1
function joinOld(m) {
  m = m || {};
  return [m.how, m.learn && 'Что узнать у клиента: ' + m.learn, m.format && 'Формат и тон: ' + m.format, m.extra].filter(x => x && String(x).trim()).join('\n\n');
}
function toV22(d) {
  const tpls = (d.templates || []).map(t => ({ text: (t.when ? t.when + ': ' : '') + (t.text || '') }));
  const first = String(d.first_message || '').trim();
  return { master: { goal: d.master?.goal || d.goal || '', how: joinOld(d.master) }, templates: first ? [{ text: first }, ...tpls].slice(0, 10) : tpls.slice(0, 10), tpl_on: first || tpls.length ? 1 : 0 };
}
if (added.includes('tpl_on')) {
  for (const r of db.prepare('SELECT * FROM scenarios').all()) {
    const v = toV22({ ...r, master: JSON.parse(r.master || '{}'), templates: JSON.parse(r.templates || '[]') });
    db.prepare(`UPDATE scenarios SET master = ?, templates = ?, tpl_on = ?, type = 'universal', draft = NULL WHERE key = ?`)
      .run(JSON.stringify(v.master), JSON.stringify(v.templates), v.tpl_on, r.key);
  }
}

const parse = r => r && ({ ...r, draft: undefined, hasDraft: !!r.draft, followups: JSON.parse(r.followups || '[]'), steps: JSON.parse(r.steps || '[]'),
  master: r.master ? JSON.parse(r.master) : masterFrom(r, JSON.parse(r.steps || '[]')), templates: JSON.parse(r.templates || '[]'),
  silence: r.silence ? JSON.parse(r.silence) : { ...DEFAULT_SILENCE }, type: 'universal', tpl_on: !!r.tpl_on,
  instructions: r.master ? (JSON.parse(r.master).how || '') : '' });
const FIELDS = ['name', 'goal', 'instructions', 'tpl_on', 'templates', 'followups', 'steps', 'silence', 'notes'];
// Рабочая версия + черновик поверх неё (то, что сейчас в редакторе)
function getDraft(key) {
  const r = db.prepare('SELECT * FROM scenarios WHERE key = ?').get(key);
  if (!r) return null;
  const live = parse(r);
  return r.draft ? { ...live, ...JSON.parse(r.draft) } : live;
}
const liveList = () => db.prepare(`SELECT key, name, goal FROM scenarios WHERE status = 'live' ORDER BY sort, name`).all();
const list = () => db.prepare('SELECT * FROM scenarios ORDER BY sort, name').all().map(parse);
const get = key => parse(db.prepare('SELECT * FROM scenarios WHERE key = ?').get(key)) || parse(db.prepare(`SELECT * FROM scenarios WHERE key = 'sales'`).get()) || list()[0];
const exists = key => !!db.prepare('SELECT 1 FROM scenarios WHERE key = ?').get(key);

const ATTACH = ['link', 'file', 'video', 'image', 'audio'];
function cleanAttach(a) {
  if (!a || !ATTACH.includes(a.kind)) return null;
  if (a.kind === 'link') { const url = String(a.url || '').trim().slice(0, 500); return /^https?:\/\/\S+$/i.test(url) ? { kind: 'link', url } : null; }
  const file = String(a.file || '');
  return /^scenarios\/[\w-]+\/[^/]+$/.test(file) ? { kind: a.kind, file, name: String(a.name || file.split('/').pop()).slice(0, 120), id: Number(a.id) || null } : null;
}
function clean(b) {
  const str = (v, n = 4000) => String(v ?? '').slice(0, n);
  const m = b.master || {};
  const goal = str(b.goal ?? m.goal).trim();
  const instructions = str(b.instructions ?? m.how ?? '', 12000);
  const templates = (Array.isArray(b.templates) ? b.templates : []).map(t => ({ text: str(t?.text).trim(), attach: cleanAttach(t?.attach) }))
    .filter(t => t.text || t.attach).map(t => t.attach ? t : { text: t.text }).slice(0, 10);
  const tpl_on = !!b.tpl_on;
  return {
    name: str(b.name, 120).trim() || 'Без названия',
    type: 'universal', goal, instructions, tpl_on, templates,
    master: { goal, how: instructions },
    // первое сообщение для рассылки = шаблон №1; без шаблонов первое сообщение пишет ИИ по цели и инструкциям
    first_message: tpl_on && templates[0] ? templates[0].text : '',
    silence: { hours: Math.max(1, Math.min(240, Number(b.silence?.hours) || DEFAULT_SILENCE.hours)), max: Math.max(0, Math.min(5, Number(b.silence?.max ?? DEFAULT_SILENCE.max))) },
    notes: str(b.notes, 8000),
    followups: (Array.isArray(b.followups) ? b.followups : []).filter(f => f && String(f.text || '').trim())
      .map(f => ({ day: Math.max(1, Math.min(90, Number(f.day) || 1)), text: str(f.text) })).sort((a, b) => a.day - b.day).slice(0, 10),
    steps: (Array.isArray(b.steps) ? b.steps : []).filter(s => s && String(s.title || s.goal || '').trim())
      .map(s => ({ title: str(s.title, 80).trim() || 'Шаг', goal: str(s.goal), say: str(s.say), next_when: str(s.next_when, 1000) })).slice(0, 20),
  };
}
// Шаблоны, которые бот реально использует (пусто, если шаблоны выключены)
const activeTemplates = sc => (sc && sc.tpl_on ? sc.templates || [] : []);

// Сохранение из редактора пишет ЧЕРНОВИК: бот в работе его не видит, пока не нажмут «Одобрить»
function saveDraft(key, body) {
  const cur = getDraft(key);
  if (!cur) throw new Error('Сценарий не найден');
  const v = clean({ ...cur, ...body });
  db.prepare(`UPDATE scenarios SET draft = ?, updated_at = datetime('now') WHERE key = ?`).run(JSON.stringify(v), key);
  emitChange({ scope: 'scenarios' });
  return getDraft(key);
}
// «Одобрить»: черновик становится рабочей версией, прошлая уходит в историю
function approve(key) {
  const before = db.prepare('SELECT * FROM scenarios WHERE key = ?').get(key);
  if (!before) throw new Error('Сценарий не найден');
  const v = clean(before.draft ? JSON.parse(before.draft) : parse(before));
  if (before.status === 'live') db.prepare('INSERT INTO scenario_history(key, data) VALUES(?, ?)').run(key, JSON.stringify({ ...before, draft: null }));
  if (!v.goal) throw new Error('Напишите цель сценария');
  if (v.tpl_on && !v.templates.length) throw new Error('Шаблоны включены, но пустые: добавьте сообщение или выключите шаблоны');
  db.prepare(`UPDATE scenarios SET name=?, goal=?, first_message=?, followups=?, steps=?, notes=?, type=?, master=?, templates=?, silence=?, tpl_on=?, draft=NULL, status='live', approved_at=datetime('now'), updated_at=datetime('now') WHERE key=?`)
    .run(v.name, v.goal, v.first_message, JSON.stringify(v.followups), JSON.stringify(v.steps), v.notes, v.type, JSON.stringify(v.master), JSON.stringify(v.templates), JSON.stringify(v.silence), v.tpl_on ? 1 : 0, key);
  emitChange({ scope: 'scenarios' });
  return get(key);
}
function discardDraft(key) { db.prepare('UPDATE scenarios SET draft = NULL WHERE key = ?').run(key); emitChange({ scope: 'scenarios' }); }
// прямое сохранение в рабочую версию (для совместимости и тестов)
function save(key, body) { saveDraft(key, body); return approve(key); }

function create(body) {
  const base = body.copy_from && exists(body.copy_from) ? getDraft(body.copy_from) : { steps: [], followups: [], goal: '', instructions: '', templates: [], tpl_on: false };
  const v = clean({ ...base, ...body, name: body.name || (base.name ? base.name + ' (копия)' : 'Новый сценарий') });
  let key = 'sc' + Date.now().toString(36);
  db.prepare(`INSERT INTO scenarios(key, name, goal, first_message, followups, steps, notes, sort, status, type, master, templates, silence, tpl_on) VALUES(?,?,?,?,?,?,?,?,'draft',?,?,?,?,?)`)
    .run(key, v.name, v.goal, v.first_message, JSON.stringify(v.followups), JSON.stringify(v.steps), v.notes, 100, v.type, JSON.stringify(v.master), JSON.stringify(v.templates), JSON.stringify(v.silence), v.tpl_on ? 1 : 0);
  emitChange({ scope: 'scenarios' });
  return getDraft(key);
}

function remove(key) {
  if (key === 'sales') throw new Error('Основной сценарий удалить нельзя');
  for (const f of files(key)) removeFile(f.id);
  db.prepare('DELETE FROM scenarios WHERE key = ?').run(key);
  db.prepare(`UPDATE contacts SET scenario = 'sales' WHERE scenario = ?`).run(key);
}

const history = key => db.prepare('SELECT id, created_at, data FROM scenario_history WHERE key = ? ORDER BY id DESC LIMIT 30').all(key)
  .map(h => { const d = JSON.parse(h.data); return { id: h.id, created_at: h.created_at, name: d.name, updated_at: d.updated_at }; });
function restore(key, historyId) {
  const h = db.prepare('SELECT data FROM scenario_history WHERE id = ? AND key = ?').get(historyId, key);
  if (!h) throw new Error('Версия не найдена');
  const raw = JSON.parse(h.data);
  let d = parse(raw);
  if (raw.tpl_on == null) d = { ...d, ...toV22({ ...d, master: raw.master ? JSON.parse(raw.master) : d.master }) , instructions: joinOld(raw.master ? JSON.parse(raw.master) : d.master) };
  if (d.master && d.instructions == null) d.instructions = d.master.how;
  d.tpl_on = !!d.tpl_on;
  return saveDraft(key, Object.fromEntries(FIELDS.map(f => [f, d[f]])));
}

// ---------- материалы сценария: фото, видео, документы ----------
const fs = require('fs'), path = require('path');
const MEDIA_DIR = () => require('./media').MEDIA_DIR;
const COMMON = '_common'; // общие материалы для всех сценариев
const KIND_BY_EXT = ext => /^(jpe?g|png|webp|gif)$/.test(ext) ? 'image' : /^(mp4|mov|m4v|3gp)$/.test(ext) ? 'video' : /^(mp3|ogg|opus|m4a|wav|aac)$/.test(ext) ? 'audio' : 'document';
const files = key => db.prepare('SELECT * FROM scenario_files WHERE scenario = ? ORDER BY id').all(key);
function addFile(key, { file_name, data, note, title }) {
  const common = key === COMMON;
  if (!common && !exists(key)) throw new Error('Сценарий не найден');
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) throw new Error('Пустой файл');
  if (buf.length > 60 * 1024 * 1024) throw new Error('Файл больше 60 МБ: сожмите видео');
  const ext = (String(file_name).split('.').pop() || '').toLowerCase();
  const base = String(file_name).replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file';
  const dir = path.join(MEDIA_DIR(), 'scenarios', key.replace(/[^a-z0-9_-]/gi, ''));
  fs.mkdirSync(dir, { recursive: true });
  let name = `${base}.${ext}`, n = 1;
  while (fs.existsSync(path.join(dir, name))) name = `${base}-${++n}.${ext}`;
  fs.writeFileSync(path.join(dir, name), buf);
  const rel = `scenarios/${path.basename(dir)}/${name}`;
  const kind = KIND_BY_EXT(ext);
  let docId = null;
  if (kind === 'document') { // текст документа уходит в базу знаний этого сценария
    try {
      const kb = require('./kb');
      const text = kb.extractText(file_name, data);
      if (text.trim()) docId = kb.upsert(null, { title: title || base, mode: 'search', scenario: common ? null : key, content: text, file_name }).id;
    } catch { /* PDF и прочее без текста: файл всё равно можно отправить */ }
  }
  const id = db.prepare('INSERT INTO scenario_files(scenario, file, title, note, kind, size, doc_id) VALUES(?,?,?,?,?,?,?)')
    .run(key, rel, title || base, note || '', kind, buf.length, docId).lastInsertRowid;
  emitChange({ scope: 'scenarios' });
  return db.prepare('SELECT * FROM scenario_files WHERE id = ?').get(id);
}
function updateFile(id, b) {
  db.prepare('UPDATE scenario_files SET title = COALESCE(?, title), note = COALESCE(?, note), doc_id = COALESCE(?, doc_id) WHERE id = ?').run(b.title ?? null, b.note ?? null, b.doc_id ?? null, id);
}
function linkDoc(id, docId) { db.prepare('UPDATE scenario_files SET doc_id = ? WHERE id = ?').run(docId, id); }
function removeFile(id) {
  const f = db.prepare('SELECT * FROM scenario_files WHERE id = ?').get(id);
  if (!f) return;
  try { fs.unlinkSync(path.join(MEDIA_DIR(), f.file)); } catch { /* уже нет */ }
  if (f.doc_id) require('./kb').remove(f.doc_id);
  db.prepare('DELETE FROM scenario_files WHERE id = ?').run(id);
}

// Подстановка переменных в тексты сценария: {имя}, {компания}
function render(text, contact) {
  const first = (contact.name || '').trim().split(/\s+/)[0];
  return String(text || '')
    .replace(/\{\s*(имя|name)\s*\}/gi, first || '')
    .replace(/\{\s*(компания|company)\s*\}/gi, contact.company || 'вашей компании')
    .replace(/(Здравствуйте|Добрый день|Привет|Добрый вечер),\s*!/g, '$1!').replace(/,\s*\./g, '.').replace(/\s{2,}/g, ' ').trim();
}

module.exports = { COMMON, TYPES, activeTemplates, liveList, files, addFile, updateFile, linkDoc, removeFile, list, get, getDraft, exists, save, saveDraft, approve, discardDraft, create, remove, history, restore, render };
