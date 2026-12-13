#!/usr/bin/env node
/**
 * Юнит 1513: пин по деревне/площадке, названной в ЗАГОЛОВКЕ, когда адрес источника
 * уровня города. Класс 1511/1512: Kantou, Episkopi, Kolossi ×2, Lofou (Лимасол) и
 * Oroklini (Ларнака) стояли ровно на центровых константах — геокодер получал
 * «<город>, Cyprus» и отдавал центр города.
 *
 * Проверяем чистые функции: кандидаты-топонимы из названия и гейт приёма точки.
 * CONTROL=1 портит ожидания и юнит обязан упасть (не должен быть слепым).
 *
 * Запуск: DRY_RUN=1 node scripts/dot-1513-title-village-check.mjs
 */
process.env.DRY_RUN = process.env.DRY_RUN || '1';
import { titleVillageCandidates, titleVillageAccept } from './collect-cyprus.mjs';

const CONTROL = process.env.CONTROL === '1';
let ok = 0;
let fail = 0;
const check = (name, cond) => {
  const want = CONTROL ? false : true;
  if (Boolean(cond) === want) { ok++; console.log(`  ok   ${name}${CONTROL ? ' [CONTROL инверсия]' : ''}`); }
  else { fail++; console.log(`  FAIL ${name} (ожидалось ${want}, получено ${Boolean(cond)})`); }
};

// ---- 1. Кандидаты из названия ----
const c1 = titleVillageCandidates('Christmas at Kantou Village');
check('Kantou попадает в кандидаты', c1.includes('Kantou'));
check('«Village» и «Christmas» отброшены', !c1.includes('Village') && !c1.includes('Christmas'));
const c2 = titleVillageCandidates('Oroklini Picnic Area');
check('Oroklini первым кандидатом', c2[0] === 'Oroklini');
check('«Picnic»/«Area» не в стоп-листе, но идут после (пара «Oroklini Picnic»)', c2.includes('Oroklini Picnic'));
const c3 = titleVillageCandidates('DECEMBER Night Live Party');
check('месяц и служебные слова не кандидаты', c3.length === 0 && !c3.includes('DECEMBER'));
const c4 = titleVillageCandidates('Kolossi Castle Wine Festival');
check('Kolossi из второго слова', c4.includes('Kolossi'));
const c5 = titleVillageCandidates('');
check('пустое название → пусто', c5.length === 0);

// ---- 2. Гейт приёма точки ----
const geoVillage = {
  lat: 34.6897525, lng: 32.9066357, cls: 'place', type: 'village',
  name: 'Kantou, Kourio, Limassol District, Cyprus',
};
check('деревня Kantou в округе Лимасола принимается',
  !!titleVillageAccept({ geo: geoVillage, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18.1 }));
check('чужой округ (Ларнака) отклоняется',
  !titleVillageAccept({ geo: { ...geoVillage, name: 'Kantou, Larnaca District, Cyprus' }, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18.1 }));
check('токен не подтверждён геокодером — отклоняется',
  !titleVillageAccept({ geo: geoVillage, token: 'Oroklini', city: 'Лимасол', distFromCityKm: 18.1 }));
check('близко к городу (1.5 км, пригород) — отклоняется',
  !titleVillageAccept({ geo: geoVillage, token: 'Kantou', city: 'Лимасол', distFromCityKm: 1.5 }));
check('дальше 60 км (другой конец острова) — отклоняется',
  !titleVillageAccept({ geo: geoVillage, token: 'Kantou', city: 'Лимасол', distFromCityKm: 70 }));
check('улица/POI (cls=highway, type=residential) — отклоняется',
  !titleVillageAccept({ geo: { ...geoVillage, cls: 'highway', type: 'residential' }, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18 }));
check('неизвестный город без округа — отклоняется',
  !titleVillageAccept({ geo: geoVillage, token: 'Kantou', city: 'Афины', distFromCityKm: 18 }));
check('Oroklini в округе Ларнаки принимается',
  !!titleVillageAccept({ geo: { lat: 34.9822755, lng: 33.6558552, cls: 'place', type: 'village', name: 'Oroklini, Larnaca District, Cyprus' }, token: 'Oroklini', city: 'Ларнака', distFromCityKm: 7.9 }));
check('пустой ответ геокодера не ломает гейт',
  titleVillageAccept({ geo: null, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18 }) === null);

// ---- 3. КОНТРОЛЬ «гейт не слепой» ----
check('[контроль] произвольная точка страны не проходит',
  !titleVillageAccept({ geo: { lat: 35.129393, lng: 33.229783, cls: 'boundary', type: 'administrative', name: 'Cyprus' }, token: 'Kantou', city: 'Лимасол', distFromCityKm: 25 }));
check('[контроль] функция приёма вообще возвращает значение на верном кейсе',
  titleVillageAccept({ geo: geoVillage, token: 'Kantou', city: 'Лимасол', distFromCityKm: 18.1 }) !== null);

console.log(`\nИТОГ 1513: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
process.exit(fail ? 1 : 0);
