// dot-1179: продолжение очереди 1177/1178 — пины карточек Чангу/Легиан, стоящие на
// ЦЕНТРОВОЙ (модальной) точке города, когда адрес карточки называет УЛИЦУ.
// DRY по умолчанию; APPLY=1 — писать в базу (после снятия 402).
//
// Арбитры (замер 30.11.2026, Nominatim, countrycodes=id, UA hermes-dot-events/1.0):
//  A. Jalan Pantai Berawa — -8.6441297,115.1537270 («Nasi Lawar Bali, 22, Jalan Pantai Berawa, Tibubeneng, Kuta Utara»).
//     Адрес карточки: «Gg. Toya Jl. Pantai Berawa No.3, Canggu, Mama Bali Rooftop»; сдвиг от константы Чангу (-8.6475,115.1436) ≈ 1.2 км.
//  B. Jalan Pantai Batu Bolong — -8.6548601,115.1318124 (highway/residential, Canggu 80363).
//     Адрес: «Jl. Pantai Batu Bolong No.93xx, Canggu, Regent Ballroom»; сдвиг ≈ 1.6 км.
//  C. Raya Pantai Pererenan (Ганг Буни) — -8.6432680,115.1264897 («Chalina Estate Mengwi, Raya Pantai Pererenan, Pengembungan, Pererenan»).
//     Адрес: «Mahamustika Riverside, Jl. Pantai Pererenan Gang Buni II No.1, Pererenan»; имя площадки в OSM молчит ⇒ пин по улице.
//  D. Jalan Pantai Kuta — -8.7111167,115.1671914 (secondary, Legian, Kuta, Badung).
//     Адрес: «Jl. Pantai Kuta No.32, Legian, Kuta Social Club»; сдвиг от константы Легиана (-8.7069,115.1667) ≈ 0.5 км.
//  E. Jalan Munduk Kedungu — -8.6496959,115.1272797 (residential, Pengembungan, Pererenan, Mengwi).
//     Адрес: «Jalan munduk kedungu, pererenan, mengwi, Arya Surf School Canggu»; сдвиг ≈ 1.9 км.
//
// ИСКЛЮЧЕНО:
//  - 18af9924 Adda Yoga (Чангу): OSM-точка на Jl. Pantai Batu Bolong, адрес карточки — Jl. Kayu Manis ⇒ противоречие, не править.
//  - 4 карточки Rip Curl (087ce056, 1c74dbf2, 1f2a0261, fa4159b4): адрес «Legian Kaja or Prama Sanur Beach» —
//    две разные площадки в одном поле, арбитра нет.
//  - Вьетнам 13 карточек очереди 1177 — Nominatim по VN-адресам 6/6 → [], арбитра в OSM нет.

import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
if (!URL_ || !KEY) { console.error('Нужны SUPABASE_URL && SUPABASE_SERVICE_ROLE (.env)'); process.exit(1); }
const db = createClient(URL_, KEY, { auth: { persistSession: false } });

const BER = { lat: -8.6441297, lng: 115.1537270 };
const BOL = { lat: -8.6548601, lng: 115.1318124 };
const PER = { lat: -8.6432680, lng: 115.1264897 };
const KUT = { lat: -8.7111167, lng: 115.1671914 };
const MUN = { lat: -8.6496959, lng: 115.1272797 };

const TARGETS = [
  { id: '108bdb81-4e02-4d80-8223-d6127e9745a6', city: 'Чангу', fb: [-8.6475, 115.1436], to: BER, ev: 'адрес: «Gg. Toya Jl. Pantai Berawa No.3, Mama Bali Rooftop»' },
  { id: 'dd916be3-5fb2-413e-8ce7-fdac9c24306a', city: 'Чангу', fb: [-8.6475, 115.1436], to: BOL, ev: 'адрес: «Jl. Pantai Batu Bolong No.93xx, Regent Ballroom»' },
  { id: '7d0c5f6f-15d0-4da4-a0df-0257245fe153', city: 'Чангу', fb: [-8.6475, 115.1436], to: PER, ev: 'адрес: «Mahamustika Riverside, Jl. Pantai Pererenan Gang Buni II No.1»' },
  { id: 'ae3b8c8f-803f-47f1-b96f-8706d9eb4900', city: 'Чангу', fb: [-8.6475, 115.1436], to: MUN, ev: 'адрес: «Jalan munduk kedungu, pererenan, Arya Surf School Canggu»' },
  { id: '78dfb455-9152-4ebe-a2a6-a1450729ddbb', city: 'Легиан', fb: [-8.7069, 115.1667], to: KUT, ev: 'адрес: «Jl. Pantai Kuta No.32, Kuta Social Club»' },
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
  console.log((APPLY ? 'PATCH ' : 'DRY   ') + t.id.slice(0, 8), String(t.ev).slice(0, 55), `${cur.lat},${cur.lng} -> ${t.to.lat},${t.to.lng} (${shift.toFixed(2)} км)`);
  if (!APPLY) { done++; continue; }
  const { data: upd, error: e2 } = await db.from('events')
    .update({ lat: t.to.lat, lng: t.to.lng }).eq('id', t.id).eq('status', 'active').select('id,lat,lng');
  if (e2) { console.error('Ошибка записи', t.id.slice(0, 8), e2.message); skip++; continue; }
  if (!upd || !upd.length) { console.log('SKIP', t.id.slice(0, 8), 'обновлено 0 строк'); skip++; continue; }
  console.log('  ok', upd[0].lat, upd[0].lng); done++;
}
console.log(`Итог: ${APPLY ? 'записано' : 'кандидатов'} ${done}, пропущено ${skip}, всего ${TARGETS.length}`);
