// Юнит 1528: цепочка «сырой город источника Кипра → cityRu → канон с центром».
// Аналог юнита 1526 для Бали. Класс, который ловим: метка города, не сводимая
// к канону CY_CITIES, оставляет пин без центра ⇒ падение на фолбэк ОСТРОВА/чужого
// города. Реальные сырые значения взяты из живой ленты Cyprus Now (срезы
// famagusta 57 + limassol 200 записей, 13.12.2026).
import { cityRu, CY_CITIES, nearestCity } from './collect-cyprus.mjs';

const CONTROL = process.env.CONTROL === '1';
let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

const CANON = Object.keys(CY_CITIES);
if (CONTROL) delete CY_CITIES['Лимасол']; // контроль: убрали центр — инвариант обязан упасть

// 1. Инвариант: у каждого канона есть числовой центр в боках острова
let badCenter = 0;
for (const [name, c] of Object.entries(CY_CITIES)) {
  const good = Number.isFinite(c.lat) && Number.isFinite(c.lng) && c.lat > 34.4 && c.lat < 35.8 && c.lng > 32.2 && c.lng < 34.7;
  if (!good) { badCenter++; console.log(`     центр вне острова: ${name}`, c); }
}
t('каждый канон CY_CITIES имеет центр на острове', badCenter === 0, `канонов ${Object.keys(CY_CITIES).length}, плохих ${badCenter}`);

// 2. Сырые города ленты, которые словарь ОБЯЗАН сводить к канону
const MUST = {
  Limassol: 'Лимасол', Famagusta: 'Фамагуста', 'Ayia Napa': 'Ая-Напа', Paralimni: 'Паралимни',
  'Limassol Marina': 'Лимасол', Kolossi: 'Лимасол', Nicosia: 'Никосия', Larnaca: 'Ларнака', Paphos: 'Пафос',
};
for (const [raw, want] of Object.entries(MUST)) {
  const got = cityRu(raw);
  t(`cityRu(${JSON.stringify(raw)}) → ${want}`, got === want && CANON.includes(got), `получено ${JSON.stringify(got)}`);
}

// 3. Сырые города-ДЕРЕВНИ без канона: cityRu обязан вернуть пусто (фолбэк по координатам),
//    а nearestCity на реальной точке события — дать канон ПРАВИЛЬНОГО округа.
const VILLAGES = [
  { raw: 'Kato Polemidia', lat: 34.689381, lng: 33.0087394, want: 'Лимасол' },
  { raw: 'Prastio Avdimou', lat: 34.729241, lng: 32.7788665, want: 'Лимасол' },
  { raw: 'Deryneia', lat: 35.06487, lng: 33.96091, want: 'Паралимни' }, // 3 км от Паралимни; район Фамагуста — метка соседнего города законна
  { raw: 'Lofou', lat: 34.8159027, lng: 32.8754162, want: 'Лимасол' },
  { raw: 'Kyperounta', lat: 34.9387, lng: 32.9759, want: 'Лимасол' },
  { raw: 'Agios Tychonas', lat: 34.7236, lng: 33.1239, want: 'Лимасол' },
];
for (const v of VILLAGES) {
  const mapped = cityRu(v.raw);
  t(`деревня «${v.raw}» не сводится к канону напрямую`, mapped === '', `получено ${JSON.stringify(mapped)}`);
  const near = nearestCity(v.lat, v.lng);
  t(`nearestCity(«${v.raw}») → ${v.want}`, near === v.want && CANON.includes(near), `получено ${JSON.stringify(near)}`);
}

// 4. Неизвестная метка без координат НЕ должна уезжать молча: сборщик в этом месте
//    берёт 'Лимасол' (строка «city = ... : 'Лимасол'»). Фиксируем это как известный
//    фолбэк, а не как «центра нет»: в ленте таких событий 0 из 257.
t('cityRu("Cyprus") пусто (страна — не город; точка-заглушка отсекается isCountryCentroid)', cityRu('Cyprus') === '');

console.log(`\nИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
