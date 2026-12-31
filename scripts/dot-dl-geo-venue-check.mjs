// Юнит: гейт «геокодер вернул площадку» в collect-danangleisure.mjs (geoHitIsVenue).
// Фикстуры — реальные ответы Nominatim (31.12.2026, countrycodes=vn, UA hermes-dot-events/1.0).
// Запуск: SUPABASE_URL=http://localhost SUPABASE_SERVICE_ROLE=x COLLECT_DL_NO_RUN=1 node scripts/dot-dl-geo-venue-check.mjs
import { geoHitIsVenue } from './collect-danangleisure.mjs';

const H = (category, type, display_name) => ({ category, type, display_name });

const cases = [
  // 1. дорога — не площадка (Bach Dang, Da Nang → highway tertiary в Хойане)
  [H('highway', 'tertiary', 'Bach Dang Street, Hội An Ward, Hoi An, Đà Nẵng, 51319, Vietnam, Hoi An'), 'Bach Dang, Da Nang', false, 'дорога'],
  // 2. парк — площадка (East Sea Park)
  [H('leisure', 'park', 'East Sea Park, Tổ dân phố Mỹ Thạnh, An Hải Ward, Đà Nẵng, 50413, Vietnam'), 'East Sea Park, 36 Vo Nguyen Giap', true, 'парк'],
  // 3. стадион — площадка (Tien Son Sport Center)
  [H('leisure', 'stadium', 'Tien Son Sport Center, Đường Doãn Khuê, Tổ dân phố 43, Hòa Cường Ward, Đà Nẵng'), 'Tien Son Sport Center, Da Nang', true, 'стадион'],
  // 4. чужой POI: по «Piano Piano» геокодер нашёл музыкальную школу «Uri Piano» — имя запроса не совпало
  [H('amenity', 'music_school', 'Uri Piano, 996, Đường Ngô Quyền, Tổ dân phố An Mỹ 2, An Hải Ward, Đà Nẵng'), 'Piano Piano, Da Nang', false, 'чужой POI'],
  // 5. центроид города (place=city) — не площадка
  [H('place', 'city', 'Đà Nẵng, Vietnam'), 'Da Nang', false, 'центроид города'],
  // 6. граница (boundary) — не площадка
  [H('boundary', 'administrative', 'Hải Châu District, Đà Nẵng, Vietnam'), 'Hai Chau, Da Nang', false, 'граница'],
  // 7. река (waterway) — не площадка
  [H('waterway', 'river', 'Sông Hàn, Đà Nẵng, Vietnam'), 'Song Han, Da Nang', false, 'река'],
  // 8. адрес без совпадения имени, но категория площадочная — принимаем (у запроса нет токенов имени)
  [H('amenity', 'cafe', 'Some Cafe, 67 Đường Phan Châu Trinh, Hải Châu, Đà Nẵng'), '67 Phan Chau Trinh, Da Nang', true, 'адрес-кафе'],
  // 9. null — не площадка
  [null, 'East Sea Park', false, 'пусто'],
];

let ok = 0;
for (const [hit, q, want, label] of cases) {
  const got = geoHitIsVenue(hit, q);
  const pass = got === want;
  if (pass) ok++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}: geoHitIsVenue → ${got} (ждали ${want})`);
}
console.log(`${ok}/${cases.length}`);
process.exit(ok === cases.length ? 0 : 1);
