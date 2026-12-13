#!/usr/bin/env node
/**
 * Юнит 1516: второй законный вид деревни у Nominatim — boundary/administrative.
 *
 * Замер живьём 13.12 (запрос ровно как в сборщике — `search?format=json&limit=1&q=<токен>, Cyprus`,
 * UA hermes-dot-events/1.0): из шести карточек класса 1511/1512 пять приходят
 * АДМИНИСТРАТИВНОЙ границей, а не place-узлом:
 *   Deryneia  35.0648670,33.9609128  boundary/administrative  «Deryneia, Paralimni - Deyneia Municipality, Famagusta District…»
 *   Kantou    34.6897525,32.9066357  boundary/administrative  «Kantou, Kourio Municipality, Limassol District…»
 *   Episkopi  34.6704337,32.9018553  boundary/administrative
 *   Kolossi   34.6781921,32.9388117  boundary/administrative
 *   Oroklini  34.9822755,33.6558552  boundary/administrative  «Oroklini, Δήμος Λάρνακας, Larnaca District…»
 * и только Lofou 34.8159027,32.8754162 — place/village. Точки админ-границ совпали
 * с арбитром 1512 до 7 знаков, т.е. центр деревни верный. Страж 1513 (только place)
 * отклонял 5 из 6.
 *
 * Запуск: DRY_RUN=1 node scripts/dot-1516-admin-village-check.mjs
 * CONTROL=1 инвертирует ожидания — юнит обязан упасть.
 */
process.env.DRY_RUN = process.env.DRY_RUN || '1';
import { titleVillageAccept } from './collect-cyprus.mjs';

const CONTROL = process.env.CONTROL === '1';
let ok = 0;
let fail = 0;
const check = (name, cond) => {
  const want = CONTROL ? false : true;
  if (Boolean(cond) === want) { ok++; console.log(`  ok   ${name}${CONTROL ? ' [CONTROL инверсия]' : ''}`); }
  else { fail++; console.log(`  FAIL ${name} (ожидалось ${want}, получено ${Boolean(cond)})`); }
};

// ---- 1. Реальные ответы геокодера (замер 1516) ----
const REAL = {
  Deryneia: { lat: 35.064867, lng: 33.9609128, cls: 'boundary', type: 'administrative', name: 'Deryneia, Paralimni - Deyneia Municipality, Famagusta District, Cyprus, 5380, Cyprus' },
  Kantou: { lat: 34.6897525, lng: 32.9066357, cls: 'boundary', type: 'administrative', name: 'Kantou, Kourio Municipality, Limassol District, Cyprus, 4631, Cyprus' },
  Episkopi: { lat: 34.6704337, lng: 32.9018553, cls: 'boundary', type: 'administrative', name: 'Episkopi, Kourio Municipality, Limassol District, Cyprus, 4620, Cyprus' },
  Kolossi: { lat: 34.6781921, lng: 32.9388117, cls: 'boundary', type: 'administrative', name: 'Kolossi, Kourio Municipality, Limassol District, Cyprus' },
  Oroklini: { lat: 34.9822755, lng: 33.6558552, cls: 'boundary', type: 'administrative', name: 'Oroklini, Δήμος Λάρνακας, Larnaca District, Cyprus' },
  Lofou: { lat: 34.8159027, lng: 32.8754162, cls: 'place', type: 'village', name: 'Lofou, Σύμπλεγμα Κοινοτήτων Κρασοχωρίων, Limassol District, Cyprus, 4716, Cyprus' },
};

check('Deryneia админ-границей принимается (Фамагуста, 7 км)',
  !!titleVillageAccept({ geo: REAL.Deryneia, token: 'Deryneia', city: 'Фамагуста', distFromCityKm: 6.8 }));
check('Kantou админ-границей принимается (Лимасол, 18 км)',
  !!titleVillageAccept({ geo: REAL.Kantou, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18.1 }));
check('Episkopi админ-границей принимается',
  !!titleVillageAccept({ geo: REAL.Episkopi, token: 'Episkopi', city: 'Лимасол', distFromCityKm: 18.2 }));
check('Kolossi админ-границей принимается',
  !!titleVillageAccept({ geo: REAL.Kolossi, token: 'Kolossi', city: 'Лимасол', distFromCityKm: 14.9 }));
check('Oroklini админ-границей принимается (Ларнака, 7.9 км)',
  !!titleVillageAccept({ geo: REAL.Oroklini, token: 'Oroklini', city: 'Ларнака', distFromCityKm: 7.9 }));
check('Lofou place/village принимается (регресс 1513)',
  !!titleVillageAccept({ geo: REAL.Lofou, token: 'Lofou', city: 'Лимасол', distFromCityKm: 17.7 }));

// ---- 2. Что новая ветка НЕ должна пропускать ----
check('Ktima — amenity/events_venue (площадка, не деревня) отклоняется',
  !titleVillageAccept({ geo: { lat: 35.0541597, lng: 33.3710714, cls: 'amenity', type: 'events_venue', name: 'Ktima Kousioumi, Chalepianon Road, Pera Chorio, Nicosia District, Cyprus' }, token: 'Ktima', city: 'Никосия', distFromCityKm: 13 }));
check('Kathikas (place/village) в ЧУЖОМ округе отклоняется',
  !titleVillageAccept({ geo: { lat: 34.9124489, lng: 32.4256458, cls: 'place', type: 'village', name: 'Kathikas, Akamas, Paphos District, Cyprus, 8573, Cyprus' }, token: 'Kathikas', city: 'Лимасол', distFromCityKm: 40 }));
check('админ-граница, где токен только в ХВОСТЕ строки, отклоняется',
  !titleVillageAccept({ geo: { lat: 34.678, lng: 32.938, cls: 'boundary', type: 'administrative', name: 'Kolossi Municipality, Limassol District, Cyprus' }, token: 'Limassol', city: 'Лимасол', distFromCityKm: 15 }));
check('админ-граница на центровой константе города (1.5 км) отклоняется',
  !titleVillageAccept({ geo: REAL.Kantou, token: 'Kantou', city: 'Лимасол', distFromCityKm: 1.5 }));
check('админ-граница дальше 60 км отклоняется',
  !titleVillageAccept({ geo: REAL.Kantou, token: 'Kantou', city: 'Лимасол', distFromCityKm: 70 }));
check('админ-граница в чужом округе отклоняется',
  !titleVillageAccept({ geo: { ...REAL.Kantou, name: 'Kantou, Larnaca District, Cyprus' }, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18 }));
check('класс boundary, но тип district (окружное событие) отклоняется',
  !titleVillageAccept({ geo: { lat: 34.7, lng: 33.0, cls: 'boundary', type: 'district', name: 'Limassol District, Cyprus' }, token: 'Limassol', city: 'Лимасол', distFromCityKm: 15 }));
check('пустой ответ геокодера не ломает гейт',
  !titleVillageAccept({ geo: null, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18 }));
check('пустой токен не принимается',
  !titleVillageAccept({ geo: REAL.Kantou, token: '', city: 'Лимасол', distFromCityKm: 18 }));

console.log(`\nИТОГ 1516: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
