// Юнит + приёмка: площадка, названная ТОЛЬКО в описании записи (класс 07.12.2026).
// Проверяет placeFromDescription() из collect-cyprus.mjs и то, что геокодер узнаёт
// названное место: у 4 карточек Лимасольского округа (Канту, Эпископи, Колосси ×2)
// пин стоял на центровой константе 34.7071,33.0226, а описание называло деревню.
//
// Запуск: DRY_RUN=1 node scripts/dot-1337-place-hint-check.mjs [SNAPSHOT=путь.json] [CONTROL=1]
// Без DRY_RUN модуль сборщика требует ключи Supabase и выходит — юнит гонять с DRY_RUN=1.
import fs from 'node:fs';
import path from 'node:path';
import { placeFromDescription, geocodePlaceHint, haversineKm } from './collect-cyprus.mjs';

const CONTROL = process.env.CONTROL === '1';
const UA = 'hermes-dot-events/1.0';
const CITY_CENTER = { lat: 34.7071, lng: 33.0226 }; // центровая константа Лимассола
const SNAP = process.env.SNAPSHOT || path.join(process.env.LOCALAPPDATA || '', 'Temp', 'dot1336-full.json');

let fail = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail++;
};

// ===== Секция A: разбор строки =====
const cases = [
  ['Location: Church Square, Kantou Date: 16 December 2026 Time: 17:00 Discover the festive', 'Church Square, Kantou'],
  ['Место проведения: Церковная площадь, Канту. Дата: 16 декабря 2026 года. Время: 17:00.', 'Церковная площадь, Канту'],
  ['Location: Eleftherias Square, Episkopi. Date: 12 December 2026', 'Eleftherias Square, Episkopi'],
  ['Venue: Apostolou Andrea Square, Kolossi; Entry: free', 'Apostolou Andrea Square, Kolossi'],
  ['Церковная площадь, Канту. Дата: 16 декабря', ''], // без ярлыка — не площадка
  ['Location: ' + 'X'.repeat(90), ''], // длинная проза не площадка
  ['The event will take place in the heart of the village near the church square', ''],
];
for (const [src, want] of cases) {
  const got = placeFromDescription(src);
  ok(`разбор «${src.slice(0, 34)}…»`, got === want, `got «${got}»`);
}

// ===== Секция B: живая приёмка геокодера на реальных описаниях =====
const VILLAGES = {
  Канту: { lat: 34.6897525, lng: 32.9066357 },
  Episkopi: { lat: 34.6704337, lng: 32.9018553 },
  Колосси: { lat: 34.6781921, lng: 32.9388117 },
};

async function geocode(q) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d?.[0]) return null;
    return { lat: parseFloat(d[0].lat), lng: parseFloat(d[0].lon), name: String(d[0].display_name || '') };
  } catch {
    return null;
  }
}

if (fs.existsSync(SNAP)) {
  const raw = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  const cards = raw.cards || raw;
  const targets = cards.filter((c) => ['b8838ec8', '0f350d28', '5243b840', 'f81519c8'].some((p) => String(c.id || '').startsWith(p)));
  console.log(`\nСнимок: целей ${targets.length}`);
  let accepted = 0;
  for (const c of targets) {
    const desc = c.description_en || c.description_ru || c.description || '';
    const hint = placeFromDescription(desc);
    if (!hint) {
      ok(`${String(c.id).slice(0, 8)}: подсказка найдена`, false, `описание «${String(desc).slice(0, 50)}»`);
      continue;
    }
    await new Promise((r) => setTimeout(r, 1300)); // Nominatim: не чаще 1 запроса в секунду
    const geo = CONTROL
      ? await geocode(`Nowhere Place Zzz, Cyprus`) // контроль: подсказка обязана быть отклонена
      : await geocodePlaceHint(hint, c.city_en || 'Limassol');
    const tok = String(hint).split(',').pop().trim();
    const good = !!(geo && tok.length >= 4 && String(geo.name).toLowerCase().includes(tok.toLowerCase()));
    // Ближайшая из известных деревень (ключи в разной письменности — сверяем по точке)
    const want = geo
      ? Object.values(VILLAGES).reduce(
          (best, v) => {
            const d = haversineKm(geo.lat, geo.lng, v.lat, v.lng);
            return d < best.d ? { d, v } : best;
          },
          { d: Infinity, v: null },
        ).d
      : null;
    const dist = want != null && Number.isFinite(want) ? want : null;
    const shiftFromCity = geo ? haversineKm(geo.lat, geo.lng, CITY_CENTER.lat, CITY_CENTER.lng) : 0;
    if (CONTROL) {
      ok(`${String(c.id).slice(0, 8)} CONTROL: подсказка отклонена`, good === false, `geo «${geo?.name?.slice(0, 40) || 'пусто'}»`);
    } else {
      ok(`${String(c.id).slice(0, 8)}: «${hint}» распознана`, good && dist != null && dist < 2, `Δдеревня ${dist?.toFixed(1)} км, сдвиг от центра ${shiftFromCity.toFixed(1)} км`);
      if (good) accepted++;
    }
  }
  if (!CONTROL) ok('принято точек', accepted === targets.length, `${accepted}/${targets.length}`);
} else {
  console.log(`\nСнимок не найден (${SNAP}) — секция B пропущена`);
}

console.log(fail ? `\nИТОГ: FAIL ${fail}` : '\nИТОГ: PASS');
process.exit(fail ? 1 : 0);
