// Городской забег замороженного снимка (под 402): по каждому городу — сколько ЖИВЫХ
// предстоящих без повтора осталось, сколько их будет через 14/30 дней и когда город
// опустеет (последняя будущая дата). 0 запросов к базе.
// Запуск: node scripts/dot-1231-city-runway.mjs [путь к events-full.json]
import { readFileSync } from 'node:fs';
const path = process.argv[2] || (process.env.LOCALAPPDATA + '/Temp/dot1230-full.json');
const d = JSON.parse(readFileSync(path, 'utf8'));
const c = d.cards || d.events || [];
if (!c.length) { console.log('СБОЙ ЗАМЕРА: 0 карточек в снимке'); process.exit(3); }
const today = process.env.TODAY || new Date().toISOString().slice(0, 10);
const D = (n) => { const t = new Date(today + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const hasRec = (e) => { const r = e.recurrence; return !!r && typeof r === 'object' && Object.keys(r).length > 0; };
const live = c.filter((e) => (e.start_date || '') >= today || hasRec(e));
const up = live.filter((e) => !hasRec(e));
const by = {};
for (const e of up) {
  const k = (e.city || '—');
  (by[k] = by[k] || []).push(e);
}
for (const e of live.filter(hasRec)) { const k = (e.city || '—'); (by[k] = by[k] || []).series = (by[k].series || 0) + 1; }
const rows = Object.entries(by).map(([k, list]) => {
  const dates = list.filter((e) => e.start_date).map((e) => e.start_date).sort();
  return {
    city: k, future: list.length,
    s14: list.filter((e) => e.start_date <= D(14)).length,
    s30: list.filter((e) => e.start_date <= D(30)).length,
    last: dates[dates.length - 1] || null,
    series: list.series || 0,
  };
}).sort((a, b) => b.future - a.future);
console.log(`снимок: карточек ${c.length} | живых ${live.length} | предстоящих без повтора ${up.length} | сегодня ${today}`);
console.log('город | предстоящих | до +14 | до +30 | последняя дата | серий');
for (const r of rows.slice(0, 18)) console.log(`${r.city} | ${r.future} | ${r.s14} | ${r.s30} | ${r.last || '—'} | ${r.series}`);
const empty14 = rows.filter((r) => r.s14 === 0).map((r) => `${r.city}(${r.series}сер)`);
console.log('опустеют в 14 дней (нет не-серийных до +14):', empty14.length ? empty14.join(', ') : 'нет');
const empty30 = rows.filter((r) => r.s30 === 0).map((r) => r.city);
console.log('опустеют в 30 дней:', empty30.length ? empty30.join(', ') : 'нет');
