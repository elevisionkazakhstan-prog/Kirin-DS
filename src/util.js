const config = require('./config');

// Телефоны Казахстана → формат WhatsApp без плюса: 77011234567
function normalizePhone(raw) {
  if (!raw) return null;
  let d = String(raw).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = '7' + d.slice(1);
  if (d.length === 10 && d.startsWith('7')) d = '7' + d;      // 7011234567
  if (d.length < 10 || d.length > 15) return null;
  return d;
}

// Локальное время Алматы
function localParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(date).map(x => [x.type, x.value]));
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour % 24, mm: +p.minute, wd };
}
// Смещение зоны в минутах для даты (Алматы = +300)
function tzOffsetMin(date = new Date()) {
  const p = localParts(date);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
}
// Локальные дата+время → Date (UTC)
function fromLocal(y, m, d, hh, mm) {
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  return new Date(guess.getTime() - tzOffsetMin(guess) * 60000);
}
const hm = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
function inWindow(date, from, to, days) {
  const p = localParts(date);
  if (days && !days.includes(p.wd)) return false;
  const t = p.hh * 60 + p.mm;
  return t >= hm(from) && t < hm(to);
}
// Ближайший момент, попадающий в окно
function nextInWindow(date, from, to, days) {
  let t = new Date(date);
  for (let i = 0; i < 8 * 24 * 4; i++) {
    if (inWindow(t, from, to, days)) return t;
    t = new Date(t.getTime() + 15 * 60000);
  }
  return t;
}

const DOW = ['', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const MON = ['', 'января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function humanDate(date) {
  const p = localParts(new Date(date));
  return `${DOW[p.wd]}, ${p.d} ${MON[p.m]}, ${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
}
function shortWhen(date) {
  const p = localParts(new Date(date)); const now = localParts();
  const time = `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
  const dayDiff = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(now.y, now.m - 1, now.d)) / 864e5);
  if (dayDiff === 0) return `сегодня в ${time}`;
  if (dayDiff === 1) return `завтра в ${time}`;
  return `${DOW[p.wd]} ${p.d} ${MON[p.m]} в ${time}`;
}

const rand = (a, b) => a + Math.random() * (b - a);
const iso = d => new Date(d).toISOString();

module.exports = { normalizePhone, localParts, fromLocal, inWindow, nextInWindow, humanDate, shortWhen, hm, rand, iso };
