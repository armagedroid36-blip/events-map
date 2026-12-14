// Юнит 1542: инвариант «метка <город>, Кипр не может стоять вне острова».
// Проверяет bbox острова по крайним точкам и по всем центровым константам городов,
// и что обе ветки пина Кипра печатают `[вне-кипра]`, а не молчат.
import fs from 'node:fs';
const src = fs.readFileSync('scripts/collect-cyprus.mjs', 'utf8');
const CONTROL = process.env.CONTROL === '1';
let ok = 0, fail = 0;
const t = (name, cond) => { if (cond) { ok++; } else { fail++; console.log('FAIL ' + name); } };

const BBOX = { latMin: 34.4, latMax: 35.85, lngMin: 32.0, lngMax: 34.75 };
const inside = (la, ln) => la > BBOX.latMin && la < BBOX.latMax && ln > BBOX.lngMin && ln < BBOX.lngMax;

// 1) Крайние точки острова внутри bbox
const extremes = {
  'Апостолос Андреас (север)': [35.6593, 34.5742],
  'Пафос, зап. побережье': [34.7550, 32.4000],
  'мыс Греко (восток)': [34.9580, 34.0840],
  'Ксилофагу (юго-восток)': [34.7580, 33.8650],
  'Какопетрия (горы)': [34.9900, 32.9030],
};
for (const [n, [la, ln]] of Object.entries(extremes)) t('bbox покрывает ' + n, inside(la, ln));

// 2) Все центровые константы городов внутри bbox
const m = src.match(/CY_CITIES\s*=\s*\{([\s\S]*?)\};/);
const cities = {};
if (m) for (const r of m[1].matchAll(/(['"]?)([A-Za-zА-Яа-яЁё\- ]+)\1\s*:\s*\{\s*lat:\s*(-?\d+\.?\d*)\s*,\s*lng:\s*(-?\d+\.?\d*)\s*\}/g)) cities[r[2].trim()] = [Number(r[3]), Number(r[4])];
t('CY_CITIES найдены', Object.keys(cities).length >= 8);
for (const [n, [la, ln]] of Object.entries(cities)) t('центр ' + n + ' в bbox', inside(la, ln));

// 3) Точка вне острова (Афины) отклоняется, точка площадки — нет
t('Афины вне bbox', !inside(37.9838, 23.7275));
t('Стамбул вне bbox', !inside(41.0082, 28.9784));
t('Лимасол в bbox', inside(34.7071, 33.0226));

// 4) Страж печатается в ОБЕИХ ветках (площадка bz + JSON-LD события)
const hits = (src.match(/\[вне-кипра\]/g) || []).length;
t('лог [вне-кипра] стоит в двух местах', hits >= 2);
t('bbox в сборщике совпадает с проверочным', /latMin:\s*34\.4/.test(src) && /lngMax:\s*34\.75/.test(src));
t('грубые пины по-прежнему отсекаются', /cyBboxOk\(lat, lng\) && !isCoarsePin\(lat, lng\)/.test(src));
if (CONTROL) {
  // Контроль чувствительности: сужаем bbox — проверки центров обязаны это заметить.
  const narrow = (la, ln) => la > 34.4 && la < 35.0 && ln > 32.0 && ln < 34.75;
  const broken = Object.values(cities).filter(([la, ln]) => !narrow(la, ln)).length;
  t('CONTROL: узкий bbox ловится (центров вне ' + broken + ')', broken > 0);
}

console.log(`${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
