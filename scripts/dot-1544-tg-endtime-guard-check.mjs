// Юнит 1544: TG-сборщик — последний, кто ставил end_time БЕЗ общего стража окончания.
// LLM-время могло дать «19:00 → 19:00» или дневной «конец раньше начала» (код TG
// превращал его в end_date +1). Проверяет: импорт и вызов cleanEndTime в реальном
// row, поведение стража на TG-сценариях, отсутствие сырого `end_time: endTime,`.
import fs from 'node:fs';
import { cleanEndTime } from './end-time-guard.mjs';

const CONTROL = process.env.CONTROL === '1';
let ok = 0, fail = 0;
const t = (name, cond) => { if (cond) ok++; else { fail++; console.log('FAIL ' + name); } };

let src = fs.readFileSync('scripts/collect-tg.mjs', 'utf8');
if (CONTROL) src = src.replace(
  'end_time: cleanEndTime({ start_date: when.date, start_time: startTime, end_date: endDate, end_time: endTime }),',
  'end_time: endTime,'
);

// 1) Статика: импорт и вызов с четырьмя полями
t('cleanEndTime импортирован', /import\s*\{\s*cleanEndTime\s*\}\s*from\s*'\.\/end-time-guard\.mjs'/.test(src));
t('вызов с датой/временем начала и конца',
  /end_time:\s*cleanEndTime\(\{\s*start_date:\s*when\.date,\s*start_time:\s*startTime,\s*end_date:\s*endDate,\s*end_time:\s*endTime\s*\}\)/.test(src));
t('сырого присвоения endTime нет', !/\n\s*end_time:\s*endTime,\s*\n/.test(src));

// 2) Поведение на TG-сценариях
const eq = cleanEndTime({ start_date: '2026-12-20', start_time: '19:00', end_date: null, end_time: '19:00' });
t('19:00→19:00 в тот же день снимается', eq === null);
const night = cleanEndTime({ start_date: '2026-12-20', start_time: '22:00', end_date: '2026-12-21', end_time: '04:00' });
t('ночной переход 22:00→04:00 остаётся', night === '04:00');
const bad = cleanEndTime({ start_date: '2026-12-20', start_time: '14:00', end_date: '2026-12-21', end_time: '13:00' });
t('дневной «конец раньше» (14:00→13:00 +1д) снимается', bad === null);
const late = cleanEndTime({ start_date: '2026-12-20', start_time: '23:00', end_date: '2026-12-21', end_time: '07:00' });
t('поздний переход 23:00→07:00 остаётся', late === '07:00');
t('пустой end_time → null', cleanEndTime({ start_date: '2026-12-20', start_time: '19:00', end_date: null, end_time: null }) === null);

// 3) Замер по снимку прода: у живых TG-карточек такого брака сейчас нет (класс превентивный)
try {
  const s = JSON.parse(fs.readFileSync('public/data/events-full.json', 'utf8'));
  const tg = (s.cards || []).filter((c) => /t\.me/.test(c.website || ''));
  let badNow = 0;
  for (const c of tg) {
    const st = c.start_time && String(c.start_time).slice(0, 5);
    const et = c.end_time && String(c.end_time).slice(0, 5);
    if (!st || !et) continue;
    if (et === st) { badNow++; continue; }
    if (et < st) {
      const next = c.end_date && c.end_date > c.start_date;
      const h = Number(et.slice(0, 2));
      const overnight = h <= 6 || (Number(st.slice(0, 2)) >= 22 && h <= 12);
      if (!(next && overnight)) badNow++;
    }
  }
  t('в снимке прода у TG-карточек брака end_time 0 (n=' + tg.length + ')', badNow === 0);
} catch (e) {
  console.log('SKIP снимок: ' + e.message);
}

console.log(`${CONTROL ? 'CONTROL ' : ''}${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
