// Замер класса: сколько событий в снимке отсекает isFinishedEvent (зеркало логики).
import fs from 'node:fs';
const snap = JSON.parse(fs.readFileSync('public/data/events.json', 'utf8'));
const cards = snap.cards || snap.events || [];
const today = '2026-11-30';
const isoDow = (iso) => { const js = new Date(iso + 'T00:00:00').getDay(); return js === 0 ? 7 : js; };
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
function nextOcc(ev) {
  const r = ev.recurrence; const first = ev.start_date;
  if (!r || !first) return first || today;
  const from = first > today ? first : today;
  const horizon = ev.end_date && ev.end_date >= today ? ev.end_date : addDays(today, 90);
  let d = from, g = 0;
  while (d <= horizon && g < 10000) {
    if (r.freq === 'daily') return d;
    if ((r.days ?? []).includes(isoDow(d))) return d;
    d = addDays(d, 1); g++;
  }
  return first;
}
function finished(ev) {
  const last = ev.end_date || ev.start_date;
  if (!last || last >= today) return false;
  if (ev.recurrence) return nextOcc(ev) < today;
  return true;
}
const fin = cards.filter(finished);
console.log('generated_at', snap.generated_at, 'всего', cards.length, 'отсеяно', fin.length);
const byCity = {};
for (const e of fin) byCity[e.city] = (byCity[e.city] || 0) + 1;
console.log(Object.entries(byCity).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => c + ' ' + n).join(', '));
const recFin = fin.filter((e) => e.recurrence).length;
console.log('из них серий (не должно быть бессрочных)', recFin);
// сколько останется живых
console.log('останется', cards.length - fin.length);
