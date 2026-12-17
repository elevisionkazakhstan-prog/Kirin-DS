// База знаний: документы, на которые бот опирается, когда клиент спрашивает не по сценарию.
// Документ «всегда» бот держит в голове целиком; документ «по вопросу» подбирается под последние сообщения клиента.
const zlib = require('zlib');
const { db, getSetting, emitChange } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT DEFAULT 'knowledge',     -- knowledge | script | faq
  mode TEXT DEFAULT 'search',        -- always | search | off
  scenario TEXT,                     -- NULL = для всех сценариев
  content TEXT NOT NULL DEFAULT '',
  file_name TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// Первый запуск новой версии: переносим знания из старых настроек в документы
function seed() {
  if (db.prepare('SELECT COUNT(*) n FROM docs').get().n) return;
  const add = (title, content, mode, kind = 'knowledge') => content && db.prepare('INSERT INTO docs(title, kind, mode, content) VALUES(?,?,?,?)').run(title, kind, mode, content);
  add('О компании, сеть и цифры', getSetting('company'), 'always');
  add('Цены', getSetting('pricing'), 'always');
  add('Встреча и оффер на неё', getSetting('kev'), 'always');
  add('Кого ведём на встречу (квалификация)', getSetting('qualification'), 'always');
}
seed();

const ALWAYS_CAP = 16000, SEARCH_CAP = 4000;

const list = () => db.prepare(`SELECT id, title, kind, mode, scenario, file_name, length(content) size, updated_at, substr(content, 1, 220) preview FROM docs ORDER BY mode = 'off', id`).all();
const get = id => db.prepare('SELECT * FROM docs WHERE id = ?').get(id);

function upsert(id, b) {
  const v = {
    title: String(b.title || '').trim().slice(0, 200) || 'Без названия',
    kind: ['knowledge', 'script', 'faq'].includes(b.kind) ? b.kind : 'knowledge',
    mode: ['always', 'search', 'off'].includes(b.mode) ? b.mode : 'search',
    scenario: b.scenario || null,
    content: String(b.content ?? '').replace(/\r\n/g, '\n').slice(0, 300000),
    file_name: b.file_name || null,
  };
  if (id) {
    const old = get(id); if (!old) throw new Error('Документ не найден');
    db.prepare(`UPDATE docs SET title=?, kind=?, mode=?, scenario=?, content=?, file_name=COALESCE(?, file_name), updated_at=datetime('now') WHERE id=?`)
      .run(v.title, v.kind, v.mode, v.scenario, v.content, v.file_name, id);
  } else {
    id = db.prepare('INSERT INTO docs(title, kind, mode, scenario, content, file_name) VALUES(?,?,?,?,?,?)').run(v.title, v.kind, v.mode, v.scenario, v.content, v.file_name).lastInsertRowid;
  }
  emitChange({ scope: 'docs' });
  return get(id);
}
const remove = id => db.prepare('DELETE FROM docs WHERE id = ?').run(id);

// ---------- поиск по базе ----------
const STOP = new Set('это как что где когда для вас нас наш ваш ваша они она оно его её если или тоже так уже еще ещё есть быть был была мне меня вам вот там тут какой какая какие сколько можно нужно надо почему зачем чтобы the and for you are with what how'.split(' '));
const stems = text => (String(text).toLowerCase().replace(/ё/g, 'е').match(/[a-zа-я0-9]{3,}/g) || [])
  .filter(w => !STOP.has(w)).map(w => /^\d+$/.test(w) ? w : w.slice(0, 5));

function chunks(doc) {
  const paras = doc.content.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const out = []; let cur = '';
  for (const p of paras) {
    if (cur && (cur + '\n\n' + p).length > 900) { out.push(cur); cur = ''; }
    cur = cur ? cur + '\n\n' + p : p;
    while (cur.length > 1400) { out.push(cur.slice(0, 1200)); cur = cur.slice(1200); }
  }
  if (cur) out.push(cur);
  return out.map(text => ({ doc: doc.title, text, terms: new Set(stems(doc.title + ' ' + text)) }));
}

function forPrompt(scenarioKey, query) {
  const docs = db.prepare(`SELECT * FROM docs WHERE mode != 'off' AND (scenario IS NULL OR scenario = '' OR scenario = ?) ORDER BY id`).all(scenarioKey);
  let always = '', used = [];
  for (const d of docs.filter(d => d.mode === 'always')) {
    const block = `## ${d.title}\n${d.content.trim()}\n\n`;
    if (always.length + block.length > ALWAYS_CAP) { always += `## ${d.title}\n${d.content.trim().slice(0, Math.max(0, ALWAYS_CAP - always.length - 200))}\n\n`; break; }
    always += block;
  }
  const pool = docs.filter(d => d.mode === 'search').flatMap(chunks);
  const q = [...new Set(stems(query))];
  let found = '';
  if (pool.length && q.length) {
    const df = t => pool.reduce((n, c) => n + (c.terms.has(t) ? 1 : 0), 0);
    const idf = Object.fromEntries(q.map(t => [t, Math.log(1 + pool.length / (1 + df(t)))]));
    const scored = pool.map(c => ({ c, s: q.reduce((s, t) => s + (c.terms.has(t) ? idf[t] : 0), 0) })).filter(x => x.s > 0.5).sort((a, b) => b.s - a.s);
    for (const { c } of scored) {
      if (found.length + c.text.length > SEARCH_CAP) continue;
      found += `## ${c.doc}\n${c.text}\n\n`; if (!used.includes(c.doc)) used.push(c.doc);
    }
  }
  return { always: always.trim(), found: found.trim(), used, searchDocs: docs.filter(d => d.mode === 'search').map(d => d.title) };
}

// ---------- разбор загруженных файлов ----------
function unzipEntry(buf, name) {
  // минимальный ZIP: ищем запись в центральном каталоге и распаковываем её (docx, xlsx, odt)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Файл повреждён или это не документ Word');
  let p = buf.readUInt32LE(eocd + 16); const n = buf.readUInt16LE(eocd + 10);
  for (let k = 0; k < n; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const fname = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    if (fname === name) {
      const lnlen = buf.readUInt16LE(off + 26), lxlen = buf.readUInt16LE(off + 28);
      const data = buf.slice(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize);
      return method === 0 ? data : zlib.inflateRawSync(data);
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}
const decodeXml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function docxText(buf) {
  const xml = unzipEntry(buf, 'word/document.xml');
  if (!xml) throw new Error('В файле нет текста Word');
  return decodeXml(xml.toString('utf8')
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<\/w:tr>/g, '\n').replace(/<\/w:tc>/g, ' | ')
    .replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
}
function extractText(fileName, base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  if (buf.length > 15 * 1024 * 1024) throw new Error('Файл больше 15 МБ');
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (ext === 'docx') return docxText(buf);
  if (['txt', 'md', 'csv', 'tsv', 'json', 'text', 'markdown'].includes(ext)) return buf.toString('utf8').replace(/^﻿/, '');
  if (['html', 'htm'].includes(ext)) return decodeXml(buf.toString('utf8').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
  if (ext === 'doc') throw new Error('Старый формат .doc не читается: сохраните файл как .docx');
  throw new Error('Этот формат пока не поддерживается: загрузите .docx, .pdf, .txt или .md');
}

module.exports = { list, get, upsert, remove, forPrompt, extractText };
