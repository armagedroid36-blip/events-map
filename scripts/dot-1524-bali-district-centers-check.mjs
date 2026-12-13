// Юнит 1524: каждый districtName из ЖИВОЙ ленты Балифорума обязан иметь центр района,
// иначе districtCenter() ставит пин на центр острова (до 60 км мимо).
// Запуск: node scripts/dot-1524-bali-district-centers-check.mjs   (CONTROL=1 — контроль слепоты)
import { readFileSync } from 'node:fs';
import { districtForBali, districtCenter, BALI_DISTRICT_CENTERS } from './bali-districts.mjs';

const CONTROL = process.env.CONTROL === '1';
const ISLAND = BALI_DISTRICT_CENTERS.bali;
let ok = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { ok++; console.log('ok  ', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
const dist = (a, b) => {
  const R = 6371; const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad; const dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

// districtName, реально приходившие из https://baliforum.ru/api/v1/events (замер 1524, 150 записей).
const FEED_LABELS = ['Печату (Улувату)', 'Чангу', 'Убуд', 'Кута', 'Семиньяк', 'Табанан', 'Унгасан', 'Джимбаран',
  'Сукавати', 'Умалас', 'Тегалаланг', 'Улувату', 'Чемаги', 'Гианьяр', 'Букит', 'Легиан', 'Денпасар',
  'Бату Белиг', 'Пандава', 'Санур', 'Балиан', 'Берава'];

for (const dn of FEED_LABELS) {
  const label = districtForBali(null, dn);
  const c = districtCenter(label);
  const island = Math.abs(c.lat - ISLAND.lat) < 1e-6 && Math.abs(c.lng - ISLAND.lng) < 1e-6;
  const shouldBeIsland = CONTROL && dn === 'Балиан'; // контроль: «сломать» одну цель
  if (shouldBeIsland) {
    check(`CONTROL «${dn}» обязан упасть на центр острова`, island, `центр ${c.lat},${c.lng}`);
    continue;
  }
  check(`«${dn}» -> «${label}» имеет свой центр (не остров)`, !island && !!c, `центр ${c.lat},${c.lng}`);
}

// Точки новых районов — из Nominatim, сверяем смысл (западное побережье / Кута-Семиньяк), не «где-то».
const batu = districtCenter('Бату Белиг');
check('Бату Белиг в полосе Кута-Чангу (lat -8.70..-8.64, lng 115.12..115.17)',
  batu.lat > -8.70 && batu.lat < -8.64 && batu.lng > 115.12 && batu.lng < 115.17, `${batu.lat},${batu.lng}`);
const balian = districtCenter('Балиан');
check('Балиан на западном берегу (lng < 115.05) и >20 км от центра острова',
  balian.lng < 115.05 && dist(balian, ISLAND) > 20, `${balian.lat},${balian.lng} ${dist(balian, ISLAND).toFixed(1)} км`);

// Статическая проверка корня: сборщик логирует пробел словаря, а не молчит.
const src = readFileSync(new URL('./collect-bali.mjs', import.meta.url), 'utf8');
check('collect-bali логирует [район-неизвестен]', src.includes('[район-неизвестен]'));
check('collect-bali импортирует BALI_DISTRICT_CENTERS для гейта', /import \{[^}]*BALI_DISTRICT_CENTERS/.test(src));
check('прежний инвариант missingCenterLabels пуст', (await import('./bali-districts.mjs')).missingCenterLabels().length === 0);

if (CONTROL) {
  // В контроле ожидаем ровно один FAIL (подменённая цель), остальные ok.
  console.log(`\nCONTROL: ok ${ok} / fail ${fail} (ожидается fail>=1)`);
  process.exit(fail >= 1 ? 0 : 2);
}
console.log(`\nИТОГ: ok ${ok} / fail ${fail}`);
process.exit(fail === 0 ? 0 : 1);
