/**
 * Гейт 1242: городские снимки обязаны покрывать ВСЕ пути CityPath.
 *
 * Класс дефекта: `src/lib/address.ts` (`cityPath`) отдаёт 'nicosia' | 'limassol'
 * | 'larnaca' | 'paphos' с beta 1.23, а зеркало в `scripts/build-events-snapshot.mjs`
 * (`cityPathOf`) сворачивало их в 'cyprus' ⇒ файлов data/events-<город>.json не
 * было, страница события получала 404 и грузила общий снимок (205 КБ gzip).
 *
 * Гейт не ходит в сеть и в базу: берёт список путей из address.ts, вынимает
 * функцию cityPathOf из генератора и прогоняет её по реальным подписям городов.
 * CONTROL=1 портит ожидание — гейт обязан покраснеть.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADDRESS = path.join(ROOT, 'src/lib/address.ts');
const GEN = path.join(ROOT, 'scripts/build-events-snapshot.mjs');

let fails = 0;
const ok = (cond, msg) => {
  if (cond) return true;
  fails += 1;
  console.log(`FAIL ${msg}`);
  return false;
};

const addressSrc = fs.readFileSync(ADDRESS, 'utf8');
const genSrc = fs.readFileSync(GEN, 'utf8');

// G1 — список путей из union CityPath
const union = addressSrc.match(/export type CityPath\s*=([\s\S]*?);/);
ok(!!union, 'G1 не найден union CityPath в address.ts');
const paths = union ? [...union[1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]) : [];
ok(paths.length >= 8, `G1 путей CityPath распознано ${paths.length} (< 8)`);

// G2 — вынимаем cityPathOf из генератора
const start = genSrc.indexOf('function cityPathOf(');
ok(start > 0, 'G2 в генераторе нет функции cityPathOf');
let end = -1;
if (start > 0) {
  let depth = 0;
  for (let i = genSrc.indexOf('{', start); i < genSrc.length; i += 1) {
    if (genSrc[i] === '{') depth += 1;
    if (genSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
}
ok(end > start, 'G2 не найден конец функции cityPathOf');
const fnText = start > 0 && end > start ? genSrc.slice(start, end) : '';
let cityPathOf = () => null;
if (fnText) {
  // eslint-disable-next-line no-new-func
  cityPathOf = new Function(`return (${fnText.replace('function cityPathOf', 'function')})`)();
}

// G3 — каждый путь имеет своё ожидаемое представление и не сворачивается
const CASES = [
  ['Лимасол, Кипр', 'limassol'],
  ['Limassol, Cyprus', 'limassol'],
  ['Никосия, Кипр', 'nicosia'],
  ['Strovolos, Cyprus', 'nicosia'],
  ['Ларнака, Кипр', 'larnaca'],
  ['Пафос, Кипр', 'paphos'],
  ['Peyia, Cyprus', 'paphos'],
  ['Ая-Напа, Кипр', 'cyprus'],
  ['Фамагуста, Кипр', 'cyprus'],
  ['Протарас, Кипр', 'cyprus'],
  ['Паралимни, Кипр', 'cyprus'],
  ['Убуд, Бали', 'bali'],
  ['Чангу, Бали', 'bali'],
  ['Дананг, Вьетнам', 'da-nang'],
  ['Нячанг, Вьетнам', 'nha-trang'],
  ['', null],
  ['Афины, Греция', null],
];
const control = String(process.env.CONTROL || '') === '1';
const cases = CASES.map(([label, want], i) => (control && i === 0 ? [label, 'cyprus'] : [label, want]));

for (const [label, want] of cases) {
  const got = cityPathOf(label);
  ok(got === want, `G3 «${label}» → ${JSON.stringify(got)}, ожидалось ${JSON.stringify(want)}`);
}

// G4 — для каждого пути из CityPath генератор умеет вернуть значение
const returns = new Set([...genSrc.matchAll(/return '([a-z-]+)';/g)].map((m) => m[1]));
for (const p of paths) ok(returns.has(p), `G4 путь «${p}» не возвращается в генераторе`);

// G5 — общий снимок страны остаётся объединением кипрских городов
ok(/CYPRUS_PATHS/.test(genSrc) && /push\('cyprus'/.test(genSrc),
  'G5 нет объединения кипрских городов в снимок страны (/cyprus/ потеряет города)');

console.log(`ИТОГ: путей ${paths.length}, кейсов ${cases.length}, провалов ${fails}`);
process.exit(fails === 0 ? 0 : 1);
