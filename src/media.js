// Фото, видео и документы, которые бот может отправлять клиентам:
// общие файлы из папки media/ и материалы конкретного сценария (media/scenarios/<сценарий>/)
const fs = require('fs'), path = require('path');
const { db } = require('./db');
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(__dirname, '..', 'media');
const MEDIA_EXT = /\.(mp4|mov|m4v|jpg|jpeg|png|webp|gif|pdf|docx|xlsx|pptx|mp3|ogg|opus|m4a|wav|aac|zip|txt|csv)$/i;
function mediaFiles() { try { return fs.readdirSync(MEDIA_DIR).filter(f => MEDIA_EXT.test(f) && !f.startsWith('.')).sort(); } catch { return []; } }
// Всё, что можно отправить в диалоге этого сценария: [{file, note, tpl}]
// Вложения шаблонов (note = '__tpl') доступны, только пока шаблон есть в сценарии и шаблоны включены
function mediaFor(scenarioKey, sc) {
  const S = require('./scenarios');
  sc = sc || (scenarioKey && S.exists(scenarioKey) ? S.get(scenarioKey) : null);
  const tplFiles = new Map();
  S.activeTemplates(sc).forEach((t, i) => { if (t.attach?.file) tplFiles.set(t.attach.file, i + 1); });
  const rows = db.prepare(`SELECT file, title, note, scenario FROM scenario_files WHERE scenario = ? OR scenario = '_common' ORDER BY scenario = '_common', id`).all(scenarioKey || '');
  const own = rows.filter(f => (f.note !== '__tpl' || tplFiles.has(f.file)) && fs.existsSync(path.join(MEDIA_DIR, f.file)))
    .map(f => f.note === '__tpl' ? { file: f.file, note: `вложение к шаблону ${tplFiles.get(f.file)}`, tpl: tplFiles.get(f.file) }
      : { file: f.file, note: (f.scenario === '_common' ? '[общий] ' : '') + [f.title, f.note].filter(Boolean).join(' — ') });
  return [...own, ...mediaFiles().map(f => ({ file: f, note: '[общий] файл из папки media' }))];
}
const mediaAllowed = (file, scenarioKey, sc) => mediaFor(scenarioKey, sc).some(f => f.file === file);
const mediaPath = file => { const p = path.resolve(MEDIA_DIR, file); if (!p.startsWith(path.resolve(MEDIA_DIR) + path.sep)) throw new Error('Неверный путь'); return p; };
function mediaSent(contactId) {
  return db.prepare(`SELECT data FROM events WHERE contact_id = ? AND type = 'media_sent'`).all(contactId)
    .map(r => { try { return JSON.parse(r.data).file; } catch { return null; } }).filter(Boolean);
}
module.exports = { MEDIA_DIR, mediaFiles, mediaFor, mediaAllowed, mediaPath, mediaSent };
