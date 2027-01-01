// Юнит плюс-кодов: scripts/plus-code.mjs
// Запуск: node scripts/dot-plus-code-check.mjs
import { findPlusCode, decodePlusCode, plusCodeFromText } from './plus-code.mjs';

const NT = { lat: 12.2388, lng: 109.1967 }; // CITY_CENTER Нячанга
const LOTUS = { lat: 12.250528, lng: 109.196003 }; // пин 10 живых карточек Lotus Arena

let pass = 0;
let fail = 0;
const km = (a, b) => {
  const R = 6371;
  const dLat = ((a.lat - b.lat) * Math.PI) / 180;
  const dLng = ((a.lng - b.lng) * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`ok   ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

// 1. полный код из адресов живых карточек → точка Lotus Arena (≤40 м)
const full = decodePlusCode('7P4F752W+6C6');
check('полный 7P4F752W+6C6 → Lotus Arena', full && km(full, LOTUS) * 1000 <= 40,
  full ? `${full.lat},${full.lng} (${Math.round(km(full, LOTUS) * 1000)} м)` : 'null');

// 2. короткий код восстанавливается от центра города
const short = decodePlusCode('752W+6C6', NT.lat, NT.lng);
check('короткий 752W+6C6 от центра Нячанга', short && km(short, LOTUS) * 1000 <= 40,
  short ? `${short.lat},${short.lng} (${Math.round(km(short, LOTUS) * 1000)} м)` : 'null');

// 3. короткий код без опоры → null
check('короткий без опоры → null', decodePlusCode('752W+6C6') === null);

// 4. контроль декодера: код центра города = CITY_CENTER (≤30 м)
const cen = decodePlusCode('7P4F65QW+GM');
check('7P4F65QW+GM = центр Нячанга', cen && km(cen, NT) * 1000 <= 30,
  cen ? `${cen.lat},${cen.lng} (${Math.round(km(cen, NT) * 1000)} м)` : 'null');

// 5. адрес живой карточки целиком
const fromAddr = plusCodeFromText('Lotus Arena Vietnam, 752W+6C6, 100/12A Tran Phu', NT.lat, NT.lng);
check('адрес с плюс-кодом → точка', fromAddr && km(fromAddr, LOTUS) * 1000 <= 40,
  fromAddr ? `${fromAddr.code} → ${fromAddr.lat},${fromAddr.lng}` : 'null');

// 6. текст без кода
check('текст без кода → null', plusCodeFromText('Кафе на набережной, вход со двора', NT.lat, NT.lng) === null);
check('findPlusCode: обычный текст → null', findPlusCode('Стоимость 500.000 vnd, 2 билета') === null);

// 7. мусор: код в нижнем регистре текста находится, «abc+de» — нет
check('нижний регистр в тексте', findPlusCode('место: 7p4f752w+6c6 nha trang') === '7P4F752W+6C6');
check('abc+de → null', findPlusCode('abc+de') === null);
check('слишком короткий хвост 752W+6 → null', decodePlusCode('7P4F752W+6', NT.lat, NT.lng) === null);

// 8. чужой ПОЛНЫЙ код (Сингапур «6PH57VP3+PR6» — пример из спецификации OLC) — далеко от опоры
const sg = decodePlusCode('6PH57VP3+PR6');
check('полный код Сингапура декодируется', sg && Math.abs(sg.lat - 1.2868) < 0.02 && Math.abs(sg.lng - 103.8545) < 0.02,
  sg ? `${sg.lat},${sg.lng}` : 'null');
check('код вне 60 км от опоры → null', plusCodeFromText('Nha Trang: 6PH57VP3+PR6', NT.lat, NT.lng) === null);

console.log(`\nИТОГ: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
