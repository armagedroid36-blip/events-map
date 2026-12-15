// Юнит 1561: двойник записи Балифорума с ДРУГИМ слагом (переименованные пары).
// Фикстуры — реальные записи ленты (10 стр. × 15, 15.12.2026). CONTROL=1 сдвигает
// точки живых карточек на ~1 км: положительные кейсы обязаны упасть.
// Запуск: COLLECT_BALI_NO_RUN=1 node --env-file=.env scripts/dot-1561-bali-slug-twin-check.mjs
import { feedTwin, twinWords } from './collect-bali.mjs';

const SAV = { lat: -8.8464743, lng: 115.1407208 };
const KIT = { lat: -8.6520, lng: 115.1380 };
let ok = 0, fail = 0;
const t = (name, cond) => { if (cond) { ok++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name); } };

let live = [
  { title: 'RAMPA в Savaya Bali', start_date: '2026-12-30', ...SAV },
  { title: 'BRUNELLO в Savaya Bali', start_date: '2027-01-31', ...SAV },
  { title: 'Ranger Trucco в Desa Kitsune', start_date: '2026-12-15', ...KIT },
  { title: 'VINTAGE CULTURE в Savaya Bali', start_date: '2026-12-19', ...SAV },
  { title: 'SPECIAL GUEST в Savaya Bali', start_date: '2026-12-26', ...SAV },
  { title: 'Новый Год 2026 в Potato Head Beach Club', start_date: '2026-12-31', lat: -8.6800, lng: 115.1600 },
  { title: 'Детский мастер-класс от 5 до 14 лет', start_date: '2026-12-12', lat: -8.5069, lng: 115.2625 },
];
const CONTROL = process.env.CONTROL === '1';
if (CONTROL) live = live.map((w) => ({ ...w, lat: w.lat + 0.01, lng: w.lng + 0.01 }));

const P = (title, startDate, pt, placeTitle) => feedTwin(live, { title, startDate, lat: pt.lat, lng: pt.lng, placeTitle });

// --- положительные: одна запись ленты двумя слагами ---
const a = P('Новогодняя вечеринка с Rampa в Savaya', '2026-12-30', SAV, 'Savaya Bali');
t('Rampa: пара «Новогодняя вечеринка с Rampa» ↔ «RAMPA в Savaya Bali» найдена', !!a && a.common.includes('rampa'));

const b = P('Brunello (Sunset Set) в Savaya Bali', '2027-01-31', SAV, 'Savaya Bali');
t('Brunello: «Brunello (Sunset Set)» ↔ «BRUNELLO» найдена', !!b && b.common.includes('brunello'));

const c = P('Ranger Trucco в Desa Kitsuné', '2026-12-15', KIT, 'Desa Kitsuné');
t('Kitsuné: акцент в названии не мешает (Ranger Trucco)', !!c && c.common.includes('ranger'));

const d = P('Vintage Culture в Savaya Bali', '2026-12-19', SAV, 'Savaya Bali');
t('Vintage Culture: регистр не мешает', !!d && d.common.includes('vintage'));

// --- отрицательные ---
const e = P('Rampa в Savaya Bali', '2026-12-31', SAV, 'Savaya Bali'); // соседний день
t('другая дата — не двойник', e === null);
const f = P('Rampa в Savaya Bali', '2026-12-30', { lat: -8.8600, lng: 115.1407 }, 'Savaya Bali'); // ~1.5 км
t('другая площадка (>150 м) — не двойник', f === null);
const g = P('Новый год с The Avalanches и Danilo Plessow', '2026-12-31', { lat: -8.6800, lng: 115.1600 }, 'Potato Head Beach Club');
t('общее только «Новый год» и площадка — не двойник', g === null);
const h = P('Детский мастер-класс по рисованию от 5 до 14 лет', '2026-12-12', { lat: -8.5069, lng: 115.2625 }, 'Убуд');
t('общее только «детский мастер-класс» — не двойник', h === null);
const i = P('BRUNELLO в Savaya Bali', '2027-01-31', SAV, 'Другая площадка'); // чужие слова площадки
t('слова СВОЕЙ площадки исключены', twinWords('BRUNELLO в Savaya Bali', 'Savaya Bali').join(',') === 'brunello');
const j = P('Мафия (спортивная)', '2026-12-15', { lat: -8.5069, lng: 115.2625 }, 'Убуд');
t('общее только «мафия» (разные игры) — не двойник', j === null);

console.log(`ИТОГ: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
if (CONTROL) {
  if (fail >= 4) { console.log('CONTROL ok: юнит чувствителен (положительные кейсы упали)'); process.exit(0); }
  console.log('CONTROL ПРОВАЛ: юнит слепой'); process.exit(1);
}
process.exit(fail ? 1 : 0);
