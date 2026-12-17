// Загрузка баз: CSV или вставка из Excel/Google Таблиц
const { db, logEvent } = require('./db');
const { normalizePhone } = require('./util');

const FIELDS = {
  phone: /тел|phone|номер|whats|ватсап|моб/i,
  name: /имя|name|фио|контакт|лпр/i,
  company: /компан|company|организ|бренд|фирма|название/i,
  position: /должн|position|роль|title/i,
  segment: /сегмент|отрасл|сфер|segment|ниша|категор/i,
  city: /город|city/i,
  note: /коммент|заметк|note|примеч|описан/i,
};

function parseTable(text) {
  text = String(text || '').replace(/^﻿/, '').trim();
  if (!text) return [];
  const firstLine = text.split(/\r?\n/)[0];
  const delim = firstLine.includes('\t') ? '\t' : (firstLine.split(';').length > firstLine.split(',').length ? ';' : ',');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  row.push(cell.trim()); rows.push(row);
  return rows.filter(r => r.some(c => c));
}

function guessMapping(header) {
  const map = {};
  header.forEach((h, i) => {
    for (const [f, re] of Object.entries(FIELDS)) if (!(f in map) && re.test(h)) { map[f] = i; break; }
  });
  return map;
}

function preview(text) {
  const rows = parseTable(text);
  if (!rows.length) return { header: [], mapping: {}, rows: [], total: 0 };
  let header = rows[0], body = rows.slice(1), hasHeader = true;
  let mapping = guessMapping(header);
  if (mapping.phone === undefined) {
    // нет заголовка: ищем колонку с телефонами
    const idx = rows[0].findIndex(c => normalizePhone(c));
    if (idx >= 0) { hasHeader = false; body = rows; header = rows[0].map((_, i) => `Колонка ${i + 1}`); mapping = { phone: idx }; }
  }
  return { header, mapping, hasHeader, rows: body.slice(0, 5), total: body.length };
}

function importList({ name, text, mapping, segment }) {
  const pv = preview(text);
  const map = mapping && Object.keys(mapping).length ? mapping : pv.mapping;
  if (map.phone === undefined) throw new Error('Не нашёл колонку с телефонами. Назовите её «Телефон»');
  const all = parseTable(text);
  const body = pv.hasHeader ? all.slice(1) : all;
  const list = db.prepare('INSERT INTO lists(name, source) VALUES(?, ?)').run(name || 'База ' + new Date().toLocaleDateString('ru-RU'), 'import');
  const listId = list.lastInsertRowid;
  const res = { list_id: listId, added: 0, updated: 0, skipped_bad: 0, skipped_optout: 0, skipped_active: 0 };
  const get = (r, f) => (map[f] !== undefined && map[f] !== null && map[f] !== '' ? (r[map[f]] || '').trim() : '') || null;

  const tx = db.transaction(() => {
    for (const r of body) {
      const phone = normalizePhone(get(r, 'phone'));
      if (!phone) { res.skipped_bad++; continue; }
      const ex = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
      const data = { name: get(r, 'name'), company: get(r, 'company'), position: get(r, 'position'), segment: get(r, 'segment') || segment || null, city: get(r, 'city'), note: get(r, 'note') };
      if (!ex) {
        db.prepare(`INSERT INTO contacts(phone, name, company, position, segment, city, note, list_id) VALUES(@phone,@name,@company,@position,@segment,@city,@note,@list_id)`)
          .run({ phone, ...data, list_id: listId });
        res.added++;
      } else if (ex.opted_out) res.skipped_optout++;
      else if (!['new', 'silent', 'lost', 'nurture'].includes(ex.stage)) res.skipped_active++;
      else {
        // старый контакт: обновим данные и вернём в новую базу (реанимация)
        db.prepare(`UPDATE contacts SET name = COALESCE(@name, name), company = COALESCE(@company, company), position = COALESCE(@position, position),
          segment = COALESCE(@segment, segment), city = COALESCE(@city, city), note = COALESCE(@note, note), list_id = @list_id,
          stage = 'new', campaign_id = NULL, touch_step = 0, next_touch_at = NULL, updated_at = datetime('now') WHERE id = @id`)
          .run({ ...data, list_id: listId, id: ex.id });
        res.updated++;
      }
    }
  });
  tx();
  logEvent(null, 'list_imported', res);
  return res;
}

module.exports = { preview, importList, parseTable };
