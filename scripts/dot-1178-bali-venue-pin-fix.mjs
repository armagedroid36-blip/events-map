// dot-1178: ремонт пинов карточек Бали, стоящих на ЦЕНТРОВОЙ точке города,
// когда адрес карточки называет площадку/улицу, найденную в OSM (Nominatim).
// DRY по умолчанию; APPLY=1 — писать в базу (только после снятия 402).
//
// Арбитры (замер 30.11.2026, Nominatim, countrycodes=id, UA hermes-dot-events/1.0):
//  A. Jalan Cempaka, Mas, Ubud — -8.5345622,115.2665433 (place/street, «Jalan Cempaka, Mas, Ubud, Gianyar, Bali 80571»).
//     Карточки Samyama Self-Healing Center несут адрес «Jl. Cempaka, Br. Kumbuh, Mas» / «Samyama Self Healing Centre
//     Jl. Cempaka, Br. Kumbuh Mas»; само имя площадки в OSM НЕ находится (Samyama → []), поэтому пин = улица из адреса.
//     Сдвиг с центровой константы Убуда (-8.5069,115.2625) ≈ 3.0–3.2 км.
//  B. Desa Potato Head Bali (Seminyak) — -8.6794068,115.1499595 («Potato Head Beach Club, Jalan Petitenget 51B,
//     Kerobokan Kelod, Kuta Utara, Badung»), адрес карточки: «Desa Potato Head Bali, Seminyak, Good Times General
//     Store - Bay 5». Сдвиг с модальной точки Семиньяка (-8.6911,115.1605) ≈ 1.7 км.
//
// ИСКЛЮЧЕНО как НЕ-дефект (проверено в этом же запуске):
//  - 41 карточка Savaya Bali (Печату): пин -8.84647,115.14072 — реальная площадка, адрес совпадает с адресом клуба.
//  - 2 карточки Nuanu (Табанан): пин -8.62722,115.0991 = «Nuanu Creative City» по Nominatim (совпадение 5 знаков).
//  - 18af9924 (Adda Yoga Canggu): OSM-точка Adda Yoga на Jl. Pantai Batu Bolong, а адрес карточки — Jl. Kayu Manis;
//    улики противоречат ⇒ не править. 7d6dba40 Dragon Tea Temple и 848caf5b — арбитра нет (Nominatim []).
//  - Чангу 108bdb81 / dd916be3 / 7d0c5f6f, Легиан 78dfb455 — арбитр в OSM не найден (следующий заход: карт-ссылка/зона).

import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
if (!URL_ || !KEY) { console.error('Нужны SUPABASE_URL && SUPABASE_SERVICE_ROLE (.env)'); process.exit(1); }
const db = createClient(URL_, KEY, { auth: { persistSession: false } });

const MAS = { lat: -8.5345622, lng: 115.2665433 };
const POTATO = { lat: -8.6794068, lng: 115.1499595 };

const TARGETS = [
  { id: '48226fb2-0d3d-4244-8d77-fc7b909e5730', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'Samyama Self-Healing Center (адрес в карточке: Samyama Self Healing Center)' },
  { id: '0843f9fd-12a9-4563-b5b3-8006104deb11', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'Samyama Self-Healing Center (адрес в карточке)' },
  { id: '3b5d7d7b-1b16-4d4a-86cd-493ddbb39401', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'Samyama Self-Healing Center (адрес в карточке)' },
  { id: 'ed0913ed-4a0a-4cff-81d5-73a7e5533bf1', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'Samyama Self-Healing Center (адрес в карточке)' },
  { id: '3903d8ed-68b7-4946-b9e1-f8ce44c548e8', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'Samyama Self-Healing Center (адрес в карточке)' },
  { id: 'fe4a4fdc-84da-422a-83f2-6b4bde663362', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'адрес карточки: «Samyama Self Healing Centre Jl. Cempaka, Br. Kumbuh Mas, Ubud»' },
  { id: 'b7028318-160b-41f0-898e-c9f5b5cca059', city: 'Убуд', fb: [-8.5069, 115.2625], to: MAS, ev: 'адрес карточки: «Br.Kumbuh, Jl. Cempaka, Mas, Kecamatan Ubud»' },
  { id: 'edf2d277-a7b7-47f4-8908-b37c45944be9', city: 'Семиньяк', fb: [-8.6911, 115.1605], to: POTATO, ev: 'адрес карточки: «Desa Potato Head Bali, Seminyak»' },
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
  const cur = { lat: Number(ev.lat), lng: Number(ev.lng) };
  const offFallback = km(cur, { lat: t.fb[0], lng: t.fb[1] });
  if (offFallback > 0.17) { console.log('SKIP', t.id.slice(0, 8), 'не на центровом фолбэке, ' + (offFallback * 1000).toFixed(0) + ' м'); skip++; continue; }
  const shift = km(cur, t.to);
  if (shift < 0.3) { console.log('SKIP', t.id.slice(0, 8), 'сдвиг <300 м'); skip++; continue; }
  console.log((APPLY ? 'PATCH ' : 'DRY   ') + t.id.slice(0, 8), t.title.slice(0, 40), `${cur.lat},${cur.lng} -> ${t.to.lat},${t.to.lng} (${shift.toFixed(2)} км) | ${t.ev}`);
  if (!APPLY) { done++; continue; }
  const { data: upd, error: e2 } = await db.from('events')
    .update({ lat: t.to.lat, lng: t.to.lng }).eq('id', t.id).eq('status', 'active').select('id,lat,lng');
  if (e2) { console.error('Ошибка записи', t.id.slice(0, 8), e2.message); skip++; continue; }
  if (!upd || !upd.length) { console.log('SKIP', t.id.slice(0, 8), 'обновлено 0 строк'); skip++; continue; }
  console.log('  ok', upd[0].lat, upd[0].lng); done++;
}
console.log(`Итог: ${APPLY ? 'записано' : 'кандидатов'} ${done}, пропущено ${skip}, всего ${TARGETS.length}`);
