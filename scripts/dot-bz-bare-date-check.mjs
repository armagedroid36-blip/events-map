// Юнит: страница bz «выставка-интервал + subEvent с ГОЛОЙ датой» (27.12.2026, 0c60cc15, bz 3b17) —
// родитель 13.10.2026→09.04.2027, subEvent 09.10 16:00Z, 10.10 08:00Z, «2027-04-09» (без времени).
// Ветка «серия» делала карточку-однодневку 09.04 без времени; теперь берём родителя-интервал.
// Контроль: серия театральных показов со временем — по-прежнему по карточке на дату;
//           без интервала родителя правило не срабатывает. Запуск: DRY_RUN=1 node scripts/dot-bz-bare-date-check.mjs
import assert from 'node:assert/strict';
import { jsonLdEvents } from './collect-cyprus.mjs';

const wrap = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const loc = (city) => ({ '@type': 'Place', name: 'Зал', address: { '@type': 'PostalAddress', addressLocality: city } });

const exhibition = wrap({
  '@context': 'https://schema.org', '@type': 'Event', name: 'Вера и идентичность',
  startDate: '2026-10-12T21:00:00+00:00', endDate: '2027-04-08T21:00:00+00:00', location: loc('Никосия'),
  subEvent: [
    { '@type': 'Event', name: 'Вера и идентичность', startDate: '2026-10-09T16:00:00.000Z', location: loc('Никосия') },
    { '@type': 'Event', name: 'Вера и идентичность', startDate: '2026-10-10T08:00:00.000Z', location: loc('Никосия') },
    { '@type': 'Event', name: 'Вера и идентичность', startDate: '2027-04-09', location: loc('Никосия') },
  ],
});

const series = wrap({
  '@context': 'https://schema.org', '@type': 'Event', name: 'Как Гринч украл Рождество',
  startDate: '2026-12-13T12:00:00+00:00', endDate: '2027-01-06T14:00:00+00:00', location: loc('Никосия'),
  subEvent: [
    { '@type': 'Event', startDate: '2026-12-26T12:00:00+00:00', location: loc('Никосия') },
    { '@type': 'Event', startDate: '2026-12-13T12:00:00+00:00', location: loc('Никосия') },
    { '@type': 'Event', startDate: '2027-01-06T12:00:00+00:00', location: loc('Никосия') },
  ],
});

const noInterval = wrap({
  '@context': 'https://schema.org', '@type': 'Event', name: 'Курс', startDate: '2027-02-01', location: loc('Никосия'),
  subEvent: [
    { '@type': 'Event', startDate: '2027-02-01', location: loc('Никосия') },
    { '@type': 'Event', startDate: '2027-02-08', location: loc('Никосия') },
  ],
});

let ok = 0;
const e1 = jsonLdEvents(exhibition);
assert.equal(e1.length, 1); ok++;
assert.equal(e1[0].endDate, '2027-04-08T21:00:00+00:00'); ok++;
assert.equal(e1[0].startDate, '2026-10-12T21:00:00+00:00'); ok++;

const e2 = jsonLdEvents(series);
assert.deepEqual(e2.map((x) => String(x.startDate).slice(0, 10)), ['2026-12-13', '2026-12-26', '2027-01-06']); ok++;

const e3 = jsonLdEvents(noInterval);
assert.equal(e3.length, 2); ok++;
assert.equal(e3[0].startDate, '2027-02-01'); ok++;
console.log(`dot-bz-bare-date-check: ${ok}/6 ok`);
