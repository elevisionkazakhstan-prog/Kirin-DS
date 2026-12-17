// Свободные окна для встреч по графику менеджеров
const { db, getSetting } = require('./db');
const { localParts, fromLocal, hm, humanDate } = require('./util');

function managers() {
  return db.prepare('SELECT * FROM managers WHERE active = 1').all();
}

function busy(managerId, start, end, bufferMin) {
  const rows = db.prepare(`SELECT starts_at FROM meetings WHERE manager_id = ? AND status IN ('planned','moved')`).all(managerId);
  const ms = getSetting('meetings').duration_min * 60000, buf = bufferMin * 60000;
  return rows.some(r => {
    const s = new Date(r.starts_at).getTime();
    return start.getTime() < s + ms + buf && end.getTime() + buf > s;
  });
}

function freeManagersAt(start) {
  const cfg = getSetting('meetings');
  const end = new Date(start.getTime() + cfg.duration_min * 60000);
  const p = localParts(start);
  const t = p.hh * 60 + p.mm;
  return managers().filter(m => {
    const days = String(m.work_days).split(',').map(Number);
    if (!days.includes(p.wd)) return false;
    if (t < hm(m.work_from) || t + cfg.duration_min > hm(m.work_to)) return false;
    return !busy(m.id, start, end, cfg.buffer_min);
  });
}

// Все свободные старты (шаг 30 минут); limit — сколько вернуть, разнесённых по дням
function freeSlots(limit = 6, now = new Date()) {
  const cfg = getSetting('meetings');
  const earliest = now.getTime() + cfg.min_lead_hours * 3600000;
  const today = localParts(now);
  const result = [];
  for (let dayOff = 0; dayOff <= cfg.days_ahead; dayOff++) {
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d + dayOff));
    const perDay = [];
    for (let minute = 9 * 60; minute <= 19 * 60; minute += 30) {
      const start = fromLocal(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), Math.floor(minute / 60), minute % 60);
      if (start.getTime() < earliest) continue;
      if (freeManagersAt(start).length) perDay.push(start);
    }
    if (!perDay.length) continue;
    // берём утро и вторую половину дня, чтобы варианты были разными
    const morning = perDay.find(s => localParts(s).hh < 13);
    const afternoon = perDay.find(s => localParts(s).hh >= 15) || perDay[perDay.length - 1];
    for (const s of [morning, afternoon]) if (s && !result.some(r => r.getTime() === s.getTime())) result.push(s);
    if (result.length >= limit) break;
  }
  return result.slice(0, limit).map(d => ({ iso: d.toISOString(), label: humanDate(d) }));
}

// Наименее загруженный свободный менеджер
function pickManager(start) {
  const free = freeManagersAt(start);
  if (!free.length) return null;
  const load = db.prepare(`SELECT manager_id, COUNT(*) n FROM meetings WHERE status = 'planned' AND starts_at >= ? GROUP BY manager_id`).all(new Date().toISOString());
  const map = Object.fromEntries(load.map(r => [r.manager_id, r.n]));
  return free.sort((a, b) => (map[a.id] || 0) - (map[b.id] || 0))[0];
}

module.exports = { freeSlots, pickManager, freeManagersAt };
