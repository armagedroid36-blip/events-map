// Юнит: цепочка «город → фолбэк-центр → зоны» для Вьетнама (Нячанг, Дананг).
// Мотив (run 1530): фолбэк Дананга стоял 16.0544/108.2022 — на 2.5 км западнее центра
// (Nominatim «Hải Châu, Đà Nẵng» 16.058954/108.219484; админ-граница 16.0685010/108.2240242),
// и 17 живых карточек без адреса/зоны пиновались мимо центра города.
// Проверки: (1) фолбэк в CITY_ZONES и в CHANNELS collect-tg СОВПАДАЮТ; (2) каждый фолбэк
// в ≤1.5 км от своего арбитра OSM; (3) якоря зон в ≤40 км от фолбэка и внутри границ Вьетнама;
// (4) у каждой зоны непустые маркеры и уникальный id; (5) CONTROL возвращает старую точку → падает.
import fs from 'node:fs';
import { CITY_ZONES } from './city-zones.mjs';

const CONTROL = process.env.CONTROL === '1';
const ARB = {
  'Нячанг': [12.2388, 109.1967], // центр Нячанга (стандартный центр города)
  'Дананг': [16.058954, 108.219484], // Nominatim Hải Châu, Đà Nẵng
};
const OLD_DN = [16.0544, 108.2022]; // прежний фолбэк Дананга — под запретом
const km = (a, b) => {
  const dy = (a[0] - b[0]) * 111.32;
  const dx = (a[1] - b[1]) * 111.32 * Math.cos((a[0] * Math.PI) / 180);
  return Math.hypot(dx, dy);
};
const ok = [];
const fail = [];
const t = (name, cond, extra = '') => (cond ? ok : fail).push(`${name}${extra ? ' | ' + extra : ''}`);

const src = fs.readFileSync(new URL('./collect-tg.mjs', import.meta.url), 'utf8');
const chans = [...src.matchAll(/city: '([^']+)',[\s\S]{0,300}?fallback: \{ lat: ([-\d.]+), lng: ([-\d.]+) \}/g)]
  .map((m) => ({ city: m[1], lat: +m[2], lng: +m[3] }));

for (const [city, cfg] of Object.entries(CITY_ZONES)) {
  let fb = [cfg.fallback.lat, cfg.fallback.lng];
  if (CONTROL && city === 'Дананг') fb = OLD_DN;
  const ch = chans.find((c) => c.city === city);
  t(`${city}: фолбэк есть в CHANNELS collect-tg`, !!ch);
  t(`${city}: фолбэк CITY_ZONES = CHANNELS`, ch && ch.lat === cfg.fallback.lat && ch.lng === cfg.fallback.lng,
    ch ? `${ch.lat},${ch.lng} vs ${cfg.fallback.lat},${cfg.fallback.lng}` : '');
  const d = km(fb, ARB[city] || fb);
  t(`${city}: фолбэк ≤1.5 км от арбитра OSM`, d <= 1.5, `${d.toFixed(2)} км`);
  if (city === 'Дананг') {
    t('Дананг: старый фолбэк 16.0544/108.2022 не вернулся', km(fb, OLD_DN) > 1.0, `${km(fb, OLD_DN).toFixed(2)} км`);
  }
  const ids = new Set();
  for (const z of cfg.zones) {
    const p = [z.coords.lat, z.coords.lng];
    t(`${city}/${z.id}: якорь ≤40 км от фолбэка`, km(p, fb) <= 40, `${km(p, fb).toFixed(1)} км`);
    t(`${city}/${z.id}: точка внутри Вьетнама`, p[0] > 8 && p[0] < 23.5 && p[1] > 102 && p[1] < 110);
    t(`${city}/${z.id}: маркеры непустые`, Array.isArray(z.markers) && z.markers.length > 0);
    t(`${city}/${z.id}: id уникален`, !ids.has(z.id)); ids.add(z.id);
  }
}

console.log(`ok ${ok.length} / fail ${fail.length}`);
for (const f of fail) console.log('FAIL:', f);
if (fail.length) process.exitCode = 1;
if (CONTROL) console.log(fail.length > 0 ? 'CONTROL: PASS (слепое правило отсутствует)' : 'CONTROL: FAIL — правило не ловит старую точку');
