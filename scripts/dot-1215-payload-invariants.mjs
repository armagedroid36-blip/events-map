// Инварианты пейлоада карточки на ЖИВЫХ данных (снимок витрины, 0 запросов к базе):
// start_date ISO YYYY-MM-DD, city непустой, title непустой, category_id есть.
import { readFileSync } from 'node:fs';

const snap = JSON.parse(readFileSync('public/data/events.json', 'utf8'));
const rows = Array.isArray(snap) ? snap : snap.cards || snap.events || snap.items || [];
if (!rows.length) {
  console.error('СБОЙ ЗАМЕРА: карточек 0 — снимок другого формата, проверять нечего (не «всё чисто»)');
  process.exit(3);
}
// CONTROL=1: порча копии в памяти — сенсор обязан увидеть ровно по 1 провалу в каждом классе.
if (process.env.CTL === '1') {
  rows.push({ ...rows[0], id: 'ctl00001', start_date: '05.12.2026' });
  rows.push({ ...rows[0], id: 'ctl00002', city: '  ' });
  rows.push({ ...rows[0], id: 'ctl00003', title: '' });
  rows.push({ ...rows[0], id: 'ctl00004', category_id: null });
}
const bad = { date: [], city: [], title: [], cat: [] };
const ISO = /^\d{4}-\d{2}-\d{2}$/;

for (const ev of rows) {
  const id = String(ev.id || '').slice(0, 8);
  const sd = ev.start_date;
  if (!sd || !ISO.test(String(sd))) bad.date.push(`${id} start_date=${JSON.stringify(sd)}`);
  if (!ev.city || !String(ev.city).trim()) bad.city.push(`${id} city=${JSON.stringify(ev.city)}`);
  if (!ev.title || !String(ev.title).trim()) bad.title.push(`${id} title=${JSON.stringify(ev.title)}`);
  if (!ev.category_id || !String(ev.category_id).trim()) bad.cat.push(`${id} category_id=${JSON.stringify(ev.category_id)}`);
}
const n = rows.length;
console.log(`Карточек в снимке: ${n} (${snap.generated_at || snap.generatedAt || '?'})`);
console.log(`start_date не ISO: ${bad.date.length}`, bad.date.slice(0, 5).join(' | '));
console.log(`city пустой: ${bad.city.length}`, bad.city.slice(0, 5).join(' | '));
console.log(`title пустой: ${bad.title.length}`, bad.title.slice(0, 5).join(' | '));
console.log(`category_id пустой: ${bad.cat.length}`, bad.cat.slice(0, 5).join(' | '));
const total = bad.date.length + bad.city.length + bad.title.length + bad.cat.length;
process.exit(total === 0 ? 0 : 2);
