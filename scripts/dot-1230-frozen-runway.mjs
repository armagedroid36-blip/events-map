// Прогонка замороженного снимка (под 402): сколько ЖИВЫХ предстоящих карточек осталось
// по регионам и на 7/14/30/60 дней. 0 запросов к базе. Запуск: node scripts/dot-1230-frozen-runway.mjs [путь к events-full.json]
const path = process.argv[2] || (process.env.LOCALAPPDATA + "/Temp/dot1230-full.json");
import { readFileSync } from 'node:fs';
const d = JSON.parse(readFileSync(path, 'utf8'));
const c = d.cards || d.events || [];
const today = '2026-12-03';
const D = (n) => { const t = new Date(today + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const hasRec = (e) => { const r = e.recurrence; return !!r && typeof r === 'object' && Object.keys(r).length > 0; };
const geo = (e) => {
  const s = (e.city || '') + '';
  if (/Бали|Убуд|Чангу|Кута|Семиньяк|Санур|Печату|Табанан|Денпасар|Джимбаран|Амед|Беноа|Улувату|Чандидаса|Кутух|Тегалаланг|Ловина|Сидемен|Сукавати|Унгасан|Легиан|Керобокан/i.test(s)) return 'Бали';
  if (/Нячанг|Дананг/i.test(s)) return 'Вьетнам';
  if (/Кипр|Никосия|Лимасол|Ларнака|Пафос|Фамагуста|Ая-Напа|Протарас|Паралимни|Полис|Троодос/i.test(s)) return 'Кипр';
  return 'другое:' + s;
};
const up = c.filter((e) => !hasRec(e) && (e.start_date || '') >= today);
console.log('всего', c.length, '| предстоящих без повтора', up.length, '| серий', c.filter(hasRec).length);
const byg = {};
for (const e of up) { const g = geo(e); byg[g] = (byg[g] || 0) + 1; }
console.log('по регионам', JSON.stringify(byg));
for (const n of [7, 14, 30, 60]) console.log('живых до +' + n + ' дн.', up.filter((e) => e.start_date <= D(n)).length);
console.log('последняя дата', up.map((e) => e.start_date).sort().pop());
