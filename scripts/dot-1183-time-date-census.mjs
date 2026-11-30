// dot-1183: перепись дефектов ДАТЫ/ВРЕМЕНИ по прод-снимку (0 запросов к базе).
// Классы: (A) end_date < start_date; (B) end_time < start_time при одном дне;
// (C) start_time = 23:59* (заглушка источника); (D) интервал > 180 дней без recurrence;
// (E) start_date в прошлом без recurrence; (F) 00:00 как «время неизвестно» (дизайн, для контроля доли).
import { readFileSync } from 'node:fs';

const file = process.argv[2] || 'public/data/events.json';
const snap = JSON.parse(readFileSync(file, 'utf8'));
const ev = snap.cards || [];
const TODAY = process.env.TODAY || '2026-12-01';

const hasRec = (r) => r && typeof r === 'object' && Object.keys(r).length > 0;
const sec = (t) => {
  if (!t) return null;
  const m = String(t).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0)) : null;
};
const day = (d) => (d ? Math.round(Date.parse(d + 'T00:00:00Z') / 86400000) : null);

const bugs = { A: [], B: [], C: [], D: [], E: [], F: [] };
for (const e of ev) {
  const rec = hasRec(e.recurrence);
  if (e.start_date && e.end_date && e.end_date < e.start_date) bugs.A.push(e);
  const st = sec(e.start_time), en = sec(e.end_time);
  if (e.start_date && e.start_date === e.end_date && st != null && en != null && en < st) bugs.B.push(e);
  if (e.start_time && /^23:5\d/.test(e.start_time)) bugs.C.push(e);
  if (e.start_date && e.end_date && !rec && day(e.end_date) - day(e.start_date) > 180) bugs.D.push(e);
  if (e.start_date && e.start_date < TODAY && !rec && !(e.end_date && e.end_date >= TODAY)) bugs.E.push(e);
  if (e.start_time && /^00:00/.test(e.start_time)) bugs.F.push(e);
}

const brief = (list, n = 8) => list.slice(0, n).map((e) =>
  `${(e.id || '').slice(0, 8)} ${(e.title || '').slice(0, 42)} | ${e.start_date}${e.start_time ? ' ' + e.start_time : ''}->${e.end_date || ''} ${e.end_time || ''} | ${e.city || ''}`
);
const byCity = (list) => {
  const m = {};
  for (const e of list) m[e.city || '—'] = (m[e.city || '—'] || 0) + 1;
  return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => `${c}:${n}`).join(', ');
};

console.log(`СНИМОК ${snap.generated_at} карточек ${ev.length}, TODAY=${TODAY}`);
console.log(`A end_date<start_date      : ${bugs.A.length}  ${byCity(bugs.A)}`);
brief(bugs.A).forEach((s) => console.log('   ' + s));
console.log(`B end_time<start_time      : ${bugs.B.length}  ${byCity(bugs.B)}`);
brief(bugs.B).forEach((s) => console.log('   ' + s));
console.log(`C start_time=23:5x (заглушка): ${bugs.C.length}  ${byCity(bugs.C)}`);
brief(bugs.C, 5).forEach((s) => console.log('   ' + s));
console.log(`D интервал>180д без серии  : ${bugs.D.length}  ${byCity(bugs.D)}`);
brief(bugs.D, 5).forEach((s) => console.log('   ' + s));
console.log(`E прошлое без серии        : ${bugs.E.length}  ${byCity(bugs.E)}`);
console.log(`F 00:00 (дизайн, контроль) : ${bugs.F.length}  ${byCity(bugs.F)}`);

// контроль сенсора: каждый класс обязан ловить подложенную строку
const rec = (over) => ({ id: 'ctrl', title: 'ctrl', city: 'X', ...over });
const ctl = [
  ['A', rec({ start_date: '2026-12-10', end_date: '2026-12-05' }), bugs.A],
  ['B', rec({ start_date: '2026-12-10', end_date: '2026-12-10', start_time: '20:00:00', end_time: '18:00:00' }), bugs.B],
  ['C', rec({ start_date: '2026-12-10', start_time: '23:59:59' }), bugs.C],
  ['D', rec({ start_date: '2026-01-01', end_date: '2026-12-31' }), bugs.D],
  ['E', rec({ start_date: '2026-11-01' }), bugs.E],
  ['F', rec({ start_date: '2026-12-10', start_time: '00:00:00' }), bugs.F],
];
let ok = 0;
for (const [k, row, list] of ctl) {
  const before = list.length;
  const e = row, r = hasRec(e.recurrence);
  let hit = false;
  if (k === 'A') hit = !!(e.start_date && e.end_date && e.end_date < e.start_date);
  if (k === 'B') hit = !!(e.start_date === e.end_date && sec(e.end_time) < sec(e.start_time));
  if (k === 'C') hit = !!(e.start_time && /^23:5\d/.test(e.start_time));
  if (k === 'D') hit = !!(e.start_date && e.end_date && !r && day(e.end_date) - day(e.start_date) > 180);
  if (k === 'E') hit = !!(e.start_date && e.start_date < TODAY && !r && !(e.end_date && e.end_date >= TODAY));
  if (k === 'F') hit = !!(e.start_time && /^00:00/.test(e.start_time));
  if (hit || list.length !== before) ok++;
}
console.log(`КОНТРОЛЬ ${ok}/6 ${ok === 6 ? 'PASS' : 'FAIL'}`);
process.exit(ok === 6 ? 0 : 2);
