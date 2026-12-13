// Юнит 1514: порядок кандидатов-топонимов, стоп-лист служебных слов и бюджет Nominatim
// у стража «пин по топониму из ЗАГОЛОВКА» (collect-cyprus.mjs).
// Запуск: DRY_RUN=1 node --env-file=.env scripts/dot-1514-title-budget-check.mjs
//          DRY_RUN=1 CONTROL=1 ... — должен падать.
import fs from 'node:fs';
import { titleVillageCandidates, titleVillageAccept, TITLE_GEO_BUDGET } from './collect-cyprus.mjs';

let ok = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) { ok++; console.log(`  ok   ${name}`); } else { fail++; console.log(`  FAIL ${name}${extra ? ' :: ' + extra : ''}`); } };
const CONTROL = process.env.CONTROL === '1';
const cands = (s) => (CONTROL ? [] : titleVillageCandidates(s));

// 1. Настоящая деревня после предлога места идёт ПЕРВОЙ (замер 1514: до Deryneia
//    дело не доходило — бюджет 4 слота съедали Strawberry/Land).
t('«… in Deryneia» → первый кандидат Deryneia', cands('Christmas Strawberry Land in Deryneia')[0] === 'Deryneia',
  JSON.stringify(cands('Christmas Strawberry Land in Deryneia')));

// 2. Служебные слова больше не тратят слоты.
const endless = cands('Endless Sun 2026-2027 Winter program – Authentic Famagusta Region Experience');
t('«Endless» отфильтрован', !endless.includes('Endless'), JSON.stringify(endless));
t('«Authentic» отфильтрован', !endless.includes('Authentic'), JSON.stringify(endless));
t('«Famagusta» остаётся кандидатом (город не режем)', endless.includes('Famagusta'), JSON.stringify(endless));

// 3. Имя города-метки не выпадает из кандидатов (его отсекает уже страж, не стоп-лист).
t('«Limassol» остаётся кандидатом', cands('Historic Limassol Walk').includes('Limassol'), JSON.stringify(cands('Historic Limassol Walk')));

// 4. Хвост после предлога не выдумывает слов, которых нет в названии.
const dery = cands('Christmas Strawberry Land in Deryneia');
t('кандидаты — только слова из названия', dery.every((w) => 'Christmas Strawberry Land in Deryneia'.includes(w.split(' ')[0])), JSON.stringify(dery));

// 5. Приём по точке не сломан правкой порядка: настоящая деревня округа принимается.
const geoOk = { lat: 34.9166, lng: 33.6, name: 'Deryneia, Famagusta, Cyprus', cls: 'place', type: 'village' };
t('деревня своего округа принимается', !!titleVillageAccept({ geo: geoOk, token: 'Deryneia', city: 'Фамагуста', distFromCityKm: 13 }));
t('чужой округ отклоняется', !titleVillageAccept({ geo: geoOk, token: 'Deryneia', city: 'Лимасол', distFromCityKm: 13 }));
t('POI (не place) отклоняется', !titleVillageAccept({ geo: { ...geoOk, cls: 'amenity', type: 'cafe' }, token: 'Deryneia', city: 'Фамагуста', distFromCityKm: 13 }));

// 6. Бюджет объявлен и реально сторожит вызовы геокодера.
t('TITLE_GEO_BUDGET объявлен и > 0', Number.isFinite(TITLE_GEO_BUDGET) && TITLE_GEO_BUDGET > 0, String(TITLE_GEO_BUDGET));
const src = fs.readFileSync(new URL('./collect-cyprus.mjs', import.meta.url), 'utf8');
t('в geocodeTitleVillage стоит гейт бюджета', /if \(titleGeoLeft <= 0\) return null;/.test(src));
t('счётчик уменьшается перед запросом', /if \(titleGeoLeft <= 0\) return null;\s*\n\s*titleGeoLeft--;\s*\n\s*const geo = await geocode/.test(src));
t('бюджет не больше 40 (иначе шаг Кипра висит)', TITLE_GEO_BUDGET <= 40, String(TITLE_GEO_BUDGET));

console.log(`\nИТОГ: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
process.exit(fail ? 1 : 0);
