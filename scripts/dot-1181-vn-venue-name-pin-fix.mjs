// dot-1181: добивка пинов ВЬЕТНАМСКИХ карточек, у которых в адресе НЕТ улицы/номера,
// но есть ИМЯ ПЛОЩАДКИ — арбитр найден Nominatim по имени площадки (countrycodes=vn,
// UA hermes-dot-events/1.0, пауза 1.6 с). Продолжение очереди 1177 → 1178 → 1179 → 1180.
// Замер 30.11.2026 (запуск 1181): из 35 карточек на центровой константе без улицы в адресе
// карт-ссылки в снимке НЕТ ни у одной (0/35), а по имени площадки OSM ответил двум:
//   A. «Leo Arabica» → 12.2958733,109.2144431 (cafe, Phạm Văn Đồng, Bắc Nha Trang) — сдвиг ≈6.6 км;
//   B. «Alam Cafe»  → 12.2527182,109.1914200 (Alam Coffee Roastery, Thống Nhất, Phước Hòa) — сдвиг ≈1.6 км.
// ИСКЛЮЧЕНО (проверено): SeaShell cafe, VICE bar, ACE Hub (Дананг), BLACK TEAM, Tê Bê → []; «My An» ушёл
// в Хюэ/Виньлонг/Донгтхап ⇒ не арбитр. Карточки без имени площадки («центр Нячанга», «йога-студия в
// центре», «красивый ресторан в центре») — пин не выдумывать.
// DRY по умолчанию; APPLY=1 — писать в базу (после снятия 402).

import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
if (!URL_ || !KEY) { console.error('Нужны SUPABASE_URL && SUPABASE_SERVICE_ROLE (.env)'); process.exit(1); }
const db = createClient(URL_, KEY, { auth: { persistSession: false } });

const NT = { lat: 12.2388, lng: 109.1967 };   // центровая константа Нячанга (фолбэк сборщика)

const LEO = { lat: 12.2958733, lng: 109.2144431 };
const ALM = { lat: 12.2527182, lng: 109.1914200 };

const TARGETS = [
  { id: '26b383f4-fda7-47c5-946b-47c0d143a986', city: 'Нячанг', fb: NT, to: LEO, name: 'Leo Arabica',
    ev: 'адрес карточки: «Leo Arabica»; OSM: Leo Arabica, Phạm Văn Đồng, Phường Bắc Nha Trang' },
  { id: 'b6f4a2cb-4fc4-4d4c-8344-06f46deaf2a5', city: 'Нячанг', fb: NT, to: ALM, name: 'Alam Cafe',
    ev: 'адрес карточки: «Alam Cafe»; OSM: Alam Coffee Roastery, Thống Nhất, Phước Hòa' },
];

const APPLY = process.env.APPLY === '1';
const km = (a, b) => {
  const R = 6371, toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

let done = 0, skip = 0;
for (const t of TARGETS) {
  const { data, error } = await db.from('events')
    .select('id,city,lat,lng,status,title,address').eq('id', t.id).limit(1);
  if (error) { console.error('Ошибка чтения', t.id.slice(0, 8), error.message); skip++; continue; }
  const ev = (data || [])[0];
  if (!ev) { console.log('SKIP', t.id.slice(0, 8), 'нет строки'); skip++; continue; }
  if (ev.status !== 'active') { console.log('SKIP', t.id.slice(0, 8), 'status=' + ev.status); skip++; continue; }
  if (!String(ev.city || '').startsWith(t.city)) { console.log('SKIP', t.id.slice(0, 8), 'city=' + ev.city); skip++; continue; }
  if (ev.lat == null || ev.lng == null) { console.log('SKIP', t.id.slice(0, 8), 'нет координат'); skip++; continue; }
  const cur = { lat: Number(ev.lat), lng: Number(ev.lng) };
  const fromFb = km(cur, t.fb);
  if (fromFb > 0.17) { console.log('SKIP', t.id.slice(0, 8), `пин не на центровой константе (${(fromFb * 1000) | 0} м)`); skip++; continue; }
  if (!String(ev.address || '').toLowerCase().includes(t.name.toLowerCase().split(' ')[0])) {
    console.log('SKIP', t.id.slice(0, 8), 'адрес не называет площадку: ' + JSON.stringify(ev.address)); skip++; continue;
  }
  const shift = km(cur, t.to);
  if (shift < 0.3 || shift > 45) { console.log('SKIP', t.id.slice(0, 8), `сдвиг вне допуска (${shift.toFixed(2)} км)`); skip++; continue; }
  console.log(`${APPLY ? 'PATCH' : 'PLAN '} ${t.id.slice(0, 8)} «${(ev.title || '').slice(0, 34)}» `
    + `${cur.lat},${cur.lng} → ${t.to.lat},${t.to.lng} (${shift.toFixed(2)} км) | ${t.ev}`);
  if (!APPLY) { done++; continue; }
  const { error: upErr } = await db.from('events').update({ lat: t.to.lat, lng: t.to.lng })
    .eq('id', t.id).eq('status', 'active');
  if (upErr) { console.error('  Ошибка записи', upErr.message); skip++; continue; }
  const { data: after } = await db.from('events').select('id,lat,lng,city').eq('id', t.id).limit(1);
  const a = (after || [])[0];
  console.log('  READBACK', a?.lat, a?.lng, a?.city);
  done++;
}
console.log(`Итого: ${APPLY ? 'обновлено' : 'кандидатов'} ${done}, пропущено ${skip}`);
