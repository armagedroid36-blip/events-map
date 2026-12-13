// Юнит 1526: цепочка «сырой districtName → канон → центр» не должна приводить на центр острова.
// missingCenterLabels() проверяет только КАНОНЫ, а вход ленты — сырые латинские/греческие метки;
// если DISTRICTS_RU переведёт ключ в канон без центра, карточка молча уедет на -8.4095,115.1889.
import {
  BALI_DISTRICT_CENTERS, DISTRICTS_RU, ADDRESS_DISTRICTS,
  districtFor, districtForBali, districtCenter, missingCenterLabels,
} from 'file:///C:/Users/armag/projects/events-map/scripts/bali-districts.mjs';

const ISLAND = BALI_DISTRICT_CENTERS.bali;
const onIsland = (p) => Math.abs(p.lat - ISLAND.lat) < 1e-6 && Math.abs(p.lng - ISLAND.lng) < 1e-6;
const CONTROL = process.env.CONTROL === '1';

// CONTROL: убираем один канон — цепочка обязана это поймать (пин уедет на центр острова)
const centers = { ...BALI_DISTRICT_CENTERS };
if (CONTROL) delete centers['печату (улувату)'];
const centerOf = (c) => centers[String(c || '').toLowerCase()] || centers.bali;

let ok = 0, fail = 0;
const t = (name, cond) => { if (cond) { ok++; console.log('ok  ', name); } else { fail++; console.log('FAIL', name); } };

// 1) все КЛЮЧИ словаря (то, что реально приходит от ленты) ведут в известный центр.
// Исключение — 'нет в списке' → 'Bali': это явный фолбэк на центр острова по смыслу значения.
const keys = Object.keys(DISTRICTS_RU).filter((k) => k !== 'нет в списке');
const badKeys = keys.filter((k) => onIsland(centerOf(districtFor('', k))));
t(`ключи DISTRICTS_RU (${keys.length}) ведут не на центр острова`, badKeys.length === 0);
if (badKeys.length) console.log('   проблемные ключи:', badKeys.join(', '));

// 2) каноны адресного словаря тоже
const badAddr = ADDRESS_DISTRICTS.filter(([, c]) => onIsland(centerOf(c))).map(([, c]) => c);
t(`каноны ADDRESS_DISTRICTS (${new Set(ADDRESS_DISTRICTS.map(([, c]) => c)).size}) имеют центр`, badAddr.length === 0);
if (badAddr.length) console.log('   без центра:', [...new Set(badAddr)].join(', '));

// 3) живые сырые метки ленты 1526: у всех есть центр после канонизации
const feed = ['Улувату', 'Чемаги', 'Гианьяр', 'Букит', 'Пандава', 'Бату Белиг', 'Балиан', 'Умалас', 'Берава', 'Печату (Улувату)'];
const rawBad = feed.filter((raw) => onIsland(centerOf(districtForBali('', raw, null))));
t(`сырые метки ленты (${feed.length}) канонизуются в известный центр`, rawBad.length === 0);
if (rawBad.length) console.log('   без центра:', rawBad.join(', '));

// 4) гео-смысл: Бату Белиг и Балиан не ближе 5 км к центру острова (1524)
const far = ['Бату Белиг', 'Балиан'].every((raw) => {
  const p = centerOf(districtForBali('', raw, null));
  const dLat = (p.lat - ISLAND.lat) * 111, dLng = (p.lng - ISLAND.lng) * 111;
  return Math.hypot(dLat, dLng) > 5;
});
t('Бату Белиг и Балиан дальше 5 км от центра острова', far);

// 5) инвариант канонов пуст
t('missingCenterLabels() пуст', missingCenterLabels().length === 0);

// 6) неизвестная метка БЕЗ центра честно падает на остров (CONTROL-поведение кода не менялось)
t('неизвестная метка → центр острова (задумано, ловится логом [район-неизвестен])', onIsland(centerOf(districtForBali('', 'Марс', null))));

console.log(`ИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
