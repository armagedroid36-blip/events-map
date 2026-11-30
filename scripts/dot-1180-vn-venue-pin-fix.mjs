// dot-1180: продолжение очереди 1177 — пины ВЬЕТНАМСКИХ карточек на центровой точке города,
// когда адрес карточки называет УЛИЦУ и номер дома.
// ПИТФОЛ 1177/1179 «Nominatim по VN-адресам 6/6 → []» ЧАСТИЧНО ЛОЖНЫЙ: молчат запросы с ИМЕНЕМ
// ПЛОЩАДКИ и полным адресом, а запрос по ОДНОЙ УЛИЦЕ + район + город отвечает (замер 30.11.2026,
// countrycodes=vn, UA hermes-dot-events/1.0, пауза 1.6 с). Без района улица уезжает в чужой город:
// «Nguyễn Duy Hiệu, Đà Nẵng» → Хойан (15.88,108.34), а «Nguyễn Duy Hiệu, An Hải, Đà Nẵng» → 16.0558,108.2395.
// DRY по умолчанию; APPLY=1 — писать в базу (после снятия 402).
//
// Арбитры (Nominatim, точкая улица, округ сверен с адресом карточки):
//  A. Đường Nguyễn Duy Hiệu, An Hải, Đà Nẵng → 16.0558271,108.2394746 (residential, An Cư 4)
//  B. Đặng Tất, Phường Bắc Nha Trang → 12.2764232,109.1997827 (residential)
//  C. Nguyễn Thiện Thuật, Phước Hòa, Nha Trang → 12.2382572,109.1936345 (tertiary)
//  D. Nguyễn Trung Hoài, Phường Tây Nha Trang → 12.2571385,109.1678362 (residential)
//  E. Hồng Bàng, Phước Hòa, Nha Trang → 12.2407732,109.1894251 (tertiary)
//
// ИСКЛЮЧЕНО: карточки без улицы в адресе («центр Нячанга», «Йога-студия в центре», Alam Cafe без улицы,
// VICE bar, Tê Bê, Bông Villa Tổ 14) — арбитра-улицы нет, пин не выдумывать.

import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
if (!URL_ || !KEY) { console.error('Нужны SUPABASE_URL && SUPABASE_SERVICE_ROLE (.env)'); process.exit(1); }
const db = createClient(URL_, KEY, { auth: { persistSession: false } });

const NT = { lat: 12.2388, lng: 109.1967 };   // центровая константа Нячанга
const DN = { lat: 16.0544, lng: 108.2022 };   // центровая константа Дананга

const NHU = { lat: 16.0558271, lng: 108.2394746 };
const DAT = { lat: 12.2764232, lng: 109.1997827 };
const NTT = { lat: 12.2382572, lng: 109.1936345 };
const NTH = { lat: 12.2571385, lng: 109.1678362 };
const HOB = { lat: 12.2407732, lng: 109.1894251 };

const TARGETS = [
  { id: 'd6e1c896-2d78-4b5f-9d44-f8b68c2fb259', city: 'Дананг', fb: DN, to: NHU, ev: 'адрес: «Mai Loan Yoga Center 1, 172/7 Nguyễn Duy Hiệu, An Hải»' },
  { id: '73a7dcea-f640-4bf7-84df-f0e1befd8467', city: 'Нячанг', fb: NT, to: DAT, ev: 'адрес: «KOKORO CAFE AND FOOD, 21 Đặng Tất, Bắc Nha Trang»' },
  { id: 'd1ad0d80-8c06-43ce-b59a-a76ef981fbaa', city: 'Нячанг', fb: NT, to: DAT, ev: 'адрес: «Vandana gastropub, 11 Đặng Tất, Vĩnh Hải, Bắc Nha Trang»' },
  { id: 'f60e58b5-1268-4ac1-8506-8fc2fa134fe3', city: 'Нячанг', fb: NT, to: NTT, ev: 'адрес: «GLOW FLOW Studio, 64A Nguyễn Thiện Thuật»' },
  { id: '2ade3739-f450-4f30-a57e-d733c574bec2', city: 'Нячанг', fb: NT, to: NTH, ev: 'адрес: «Kinzadza, 11d Nguyễn Trung Hoài, Tây Nha Trang»' },
  { id: '717f1962-cc49-41d7-a278-bbe966e18621', city: 'Нячанг', fb: NT, to: HOB, ev: 'адрес: «CCCP COFFEE HỒNG BÀNG, 112 Đ. Hồng Bàng, Tân Tiến»' },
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
  const from = { lat: Number(ev.lat), lng: Number(ev.lng) };
  if (!Number.isFinite(from.lat) || !Number.isFinite(from.lng)) { console.log('SKIP', t.id.slice(0, 8), 'нет пина'); skip++; continue; }
  const dFb = km(from, t.fb);
  if (dFb > 0.17) { console.log('SKIP', t.id.slice(0, 8), 'не на центровой точке (', dFb.toFixed(2), 'км )'); skip++; continue; }
  const shift = km(from, t.to);
  if (shift < 0.3 || shift > 45) { console.log('SKIP', t.id.slice(0, 8), 'сдвиг', shift.toFixed(2), 'км вне (0.3;45)'); skip++; continue; }
  console.log((APPLY ? 'FIX ' : 'DRY '), t.id.slice(0, 8), ev.title.slice(0, 40), '|', t.ev, '| сдвиг', shift.toFixed(2), 'км →', t.to.lat, t.to.lng);
  if (APPLY) {
    const { error: e2 } = await db.from('events').update({ lat: t.to.lat, lng: t.to.lng })
      .eq('id', ev.id).eq('status', 'active');
    if (e2) { console.error('Ошибка записи', t.id.slice(0, 8), e2.message); skip++; continue; }
  }
  done++;
}
console.log(`Итого: ${APPLY ? 'обновлено' : 'кандидатов'} ${done}, пропущено ${skip}`);
