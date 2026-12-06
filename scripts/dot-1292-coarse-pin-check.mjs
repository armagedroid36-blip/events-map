// Юнит класса «грубый пин-страна» (isCoarsePin в collect-cyprus.mjs), запуск 1292.
// DRY_RUN=1 нужен: модуль при импорте не должен собирать данные.
// CONTROL=1 — правило выключено (всегда false): тест обязан провалиться.
import { isCoarsePin } from './collect-cyprus.mjs';

const CONTROL = process.env.CONTROL === '1';
const rule = (lat, lng) => (CONTROL ? false : isCoarsePin(lat, lng));

const cases = [
  ['1c7bf184 Woofer Weekend 35,33', 35, 33, true],
  ['5ebff491 Та Пезунья 35,33.5', 35, 33.5, true],
  ['центроид острова 35.126413,33.429859', 35.126413, 33.429859, false],
  ['VinWonders Нячанг 12.2186,109.241', 12.2186, 109.241, false],
  ['Печату −8.8115,115.1', -8.8115, 115.1, false],
  ['центр Никосии 35.166,33.366', 35.166, 33.366, false],
  ['площадка Лимасол 34.6786322,33.0413055', 34.6786322, 33.0413055, false],
  ['NaN', NaN, 33, false],
];

let pass = 0;
for (const [name, lat, lng, want] of cases) {
  const got = rule(lat, lng);
  const ok = got === want;
  if (ok) pass += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: got ${got}, want ${want}`);
}
console.log(`ИТОГ: ${pass}/${cases.length} ${CONTROL ? '(КОНТРОЛЬ: правило выключено)' : ''}`);
if (CONTROL) {
  const broken = pass !== 0 ? 'PASS (тест не слепой)' : 'СЛЕПОЙ ТЕСТ';
  console.log(`КОНТРОЛЬ: ${broken}`);
  process.exit(pass === 0 ? 0 : 1);
}
process.exit(pass === cases.length ? 0 : 1);
