'use strict';
// Выгрузка контактов: Excel (.xlsx, без внешних библиотек), CSV и TXT.
const zlib = require('zlib');

const COLS = [
  ['company', 'Компания'], ['name', 'Имя'], ['position', 'Должность'], ['role', 'Роль'], ['void_prompt', 'Запрос для Void'],
  ['phone', 'Телефон'], ['email', 'Email'], ['type', 'Тип контакта'], ['status', 'Статус'],
  ['linkedin', 'LinkedIn'], ['instagram', 'Instagram'], ['source', 'Источник'], ['confidence', 'Уверенность'], ['website', 'Сайт'],
];

function rowsOf(contacts, ids) {
  const list = Array.isArray(contacts) ? contacts : [];
  const pick = Array.isArray(ids) && ids.length ? list.filter((_, i) => ids.includes(i)) : list;
  return pick.map(c => COLS.map(([k]) => String(c[k] == null ? '' : c[k]).replace(/\r?\n/g, ' ').trim()));
}

function txt(contacts, ids, title) {
  const rows = rowsOf(contacts, ids);
  const lines = [title || 'Контакты Elevision', `Выгружено: ${new Date().toLocaleString('ru-RU')}`, `Всего: ${rows.length}`, ''];
  rows.forEach((r, i) => {
    const [company, name, position, role, voidPrompt, phone, email, type, status, linkedin, instagram, source] = r;
    lines.push(`${i + 1}. ${name || '(имя не указано)'}${position ? ' — ' + position : ''}`);
    if (company) lines.push(`   Компания: ${company}`);
    if (role) lines.push(`   Роль: ${role}`);
    if (voidPrompt) lines.push(`   Запрос для @Voidtebot: ${voidPrompt.replace(/\n+/g, ' | ')}`);
    if (phone) lines.push(`   Телефон: ${phone}${type ? ' (' + type + ')' : ''}`);
    if (email) lines.push(`   Email: ${email}`);
    if (linkedin) lines.push(`   LinkedIn: ${linkedin}`);
    if (instagram) lines.push(`   Instagram: ${instagram}`);
    if (status) lines.push(`   Статус: ${status}`);
    if (source) lines.push(`   Источник: ${source}`);
    lines.push('');
  });
  return lines.join('\n');
}

function csv(contacts, ids) {
  const esc = v => /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const rows = rowsOf(contacts, ids);
  return '\uFEFF' + [COLS.map(c => c[1]), ...rows].map(r => r.map(esc).join(';')).join('\r\n');
}

function xmlEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}
function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
function sheetXml(rows) {
  const all = [COLS.map(c => c[1]), ...rows];
  const body = all.map((r, ri) => {
    const cells = r.map((v, ci) => {
      const ref = colName(ci) + (ri + 1);
      if (ri === 0) return `<c r="${ref}" s="1" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`;
      // телефоны и числа — строкой, чтобы Excel не съедал +7 и ведущие нули
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${COLS.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === 1 || i === 0 ? 30 : 22}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`;
}

// Минимальный ZIP (deflate) для xlsx
function crc32(buf) {
  let c, crc = 0xFFFFFFFF;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xFF;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function zip(files) {
  const chunks = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = Buffer.from(f.data, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    chunks.push(local, name, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(0, 12); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt16LE(0, 30); cd.writeUInt16LE(0, 32); cd.writeUInt16LE(0, 34); cd.writeUInt16LE(0, 36); cd.writeUInt32LE(0, 38); cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, cdBuf, end]);
}

function xlsx(contacts, ids, title) {
  const sheet = sheetXml(rowsOf(contacts, ids));
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc((title || 'Контакты').slice(0, 28).replace(/[\\\/?*\[\]:]/g, ' '))}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ];
  return zip(files);
}

function summary(contacts, ids) {
  const rows = rowsOf(contacts, ids);
  const phones = rows.filter(r => r[4]).length; const emails = rows.filter(r => r[5]).length;
  return `${rows.length} контакт(ов), с телефоном: ${phones}, с email: ${emails}`;
}

module.exports = { txt, csv, xlsx, rowsOf, summary, COLS };
