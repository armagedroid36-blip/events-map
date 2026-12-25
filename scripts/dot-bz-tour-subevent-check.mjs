// Юнит: страница bz-тура (родительский Event + subEvent в РАЗНЫХ городах) — берём самую
// раннюю ночь, без интервала; subEvent одного города (многодневный фестиваль) — родитель;
// обычная страница — без изменений. Запуск: DRY_RUN=1 node scripts/dot-bz-tour-subevent-check.mjs
import assert from 'node:assert/strict';
import { jsonLdEvents } from './collect-cyprus.mjs';

const wrap = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const loc = (city, name, lat, lng) => ({ '@type': 'Place', name, address: { '@type': 'PostalAddress', addressLocality: city }, geo: { latitude: lat, longitude: lng } });

const tour = wrap({
  '@context': 'https://schema.org', '@type': 'Event', name: 'Тур',
  startDate: '2027-02-10T18:00:00+00:00', endDate: '2027-02-11T18:00:00+00:00',
  location: loc('Никосия', 'Муниципальный театр Никосии', 35.1727784, 33.3547084),
  subEvent: [
    { '@type': 'Event', name: 'Тур', startDate: '2027-02-11T18:00:00.000Z', location: loc('Лимасол', 'Паттихио', 34.6812148, 33.0437204) },
    { '@type': 'Event', name: 'Тур', startDate: '2027-02-10T18:00:00.000Z', location: loc('Никосия', 'Муниципальный театр Никосии', 35.1727784, 33.3547084) },
  ],
});
const festival = wrap({
  '@type': 'Event', name: 'Фестиваль', startDate: '2027-03-02T10:00:00+00:00', endDate: '2027-03-04T22:00:00+00:00',
  location: loc('Лимасол', 'Набережная', 34.7, 33.0),
  subEvent: [
    { '@type': 'Event', startDate: '2027-03-02T10:00:00+00:00', location: loc('Лимасол', 'Набережная', 34.7, 33.0) },
    { '@type': 'Event', startDate: '2027-03-03T10:00:00+00:00', location: loc('Лимасол', 'Набережная', 34.7, 33.0) },
  ],
});
const plain = wrap({ '@type': 'Event', name: 'Обычное', startDate: '2027-04-01T18:00:00+00:00', location: loc('Пафос', 'Маркидио', 34.77, 32.42) });
// Несколько сеансов В ОДИН ДЕНЬ (лог 25.12: 5 сеансов 26.12) — серия по датам тут ни при чём.
const sameDayShows = wrap({
  '@type': 'Event', name: 'Детский спектакль', startDate: '2026-12-26T09:15:00+00:00', endDate: '2026-12-26T20:00:00+00:00',
  location: loc('Никосия', 'Театр', 35.17, 33.36),
  subEvent: [
    { '@type': 'Event', startDate: '2026-12-26T09:15:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
    { '@type': 'Event', startDate: '2026-12-26T12:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
    { '@type': 'Event', startDate: '2026-12-26T16:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
    { '@type': 'Event', startDate: '2026-12-26T18:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
    { '@type': 'Event', startDate: '2026-12-26T20:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
  ],
});

// Один город, даты НЕ подряд (1783): каждый вечер — отдельной карточкой, без интервала
// (раньше брался только первый, а страница уходила в `websites` и остальные даты терялись).
const oneCitySeries = wrap({
  '@type': 'Event', name: 'Как Гринч украл Рождество', startDate: '2026-12-13T12:00:00+00:00', endDate: '2027-01-06T14:00:00+00:00',
  location: loc('Никосия', 'Театр', 35.17, 33.36),
  subEvent: [
    { '@type': 'Event', startDate: '2026-12-26T12:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
    { '@type': 'Event', startDate: '2026-12-13T12:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
    { '@type': 'Event', startDate: '2027-01-06T12:00:00+00:00', location: loc('Никосия', 'Театр', 35.17, 33.36) },
  ],
});

let ok = 0; const total = 11;
{
  const e = jsonLdEvents(tour);
  assert.equal(e.length, 1); ok++;
  assert.equal(e[0].startDate, '2027-02-10T18:00:00.000Z'); ok++;
  assert.equal(e[0].endDate, undefined); ok++;
  assert.equal(e[0].location.address.addressLocality, 'Никосия'); ok++;
}
{
  const e = jsonLdEvents(festival);
  assert.equal(e.length, 1);
  assert.equal(e[0].name, 'Фестиваль');
  assert.equal(e[0].endDate, '2027-03-04T22:00:00+00:00'); ok++;
}
{
  const e = jsonLdEvents(plain);
  assert.equal(e.length, 1);
  assert.equal(e[0].name, 'Обычное'); ok++;
}
{
  const e = jsonLdEvents(sameDayShows);
  assert.equal(e.length, 1); ok++;
  assert.equal(e[0].endDate, '2026-12-26T20:00:00+00:00'); ok++;
}
{
  const e = jsonLdEvents(oneCitySeries);
  assert.equal(e.length, 3); ok++;
  assert.deepEqual(e.map((x) => String(x.startDate).slice(0, 10)), ['2026-12-13', '2026-12-26', '2027-01-06']); ok++;
  assert.equal(e.every((x) => x.endDate === undefined && x.name === 'Как Гринч украл Рождество'), true); ok++;
}
console.log(`bz-tour-subevent: ${ok}/${total} OK`);
