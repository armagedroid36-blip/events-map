// Юнит «городской запрос геокодера не даёт пин» (класс 31.12.2026).
// CN-карточка без venue и адресом «Никосия, Кипр» уходила в Nominatim запросом
// из одного названия города → узел place/city 35.1746503,33.3638783 (Lefkoşa,
// ~1.5 км от центра Никосии) вместо центровой константы города.
import { geoQueryCityOnly, geoQueryParts } from './collect-cyprus.mjs';

const cases = [
  // CN-карточка без venue, адрес-заглушка «Никосия, Кипр» → только город
  { name: 'cn city-only nicosia', src: { venue: '', address: 'Никосия, Кипр', city: 'Никосия, Кипр', cityEn: 'Nicosia' }, want: true },
  { name: 'cn city-only limassol en city', src: { venue: null, address: 'Лимасол, Кипр', city: 'Лимасол, Кипр', cityEn: 'Limassol' }, want: true },
  // деревня/площадка в адресе — геокодер нужен
  { name: 'village in address', src: { venue: '', address: 'Lofou, Лимасол', city: 'Лимасол, Кипр' }, want: false },
  { name: 'venue named', src: { venue: 'Markideio Theatre', address: 'Пафос, Кипр', city: 'Пафос, Кипр' }, want: false },
  { name: 'address another town', src: { venue: '', address: 'Ая-Напа, Кипр', city: 'Никосия, Кипр' }, want: false },
  { name: 'street hint', src: { venue: '', address: 'Andrea Geroudi 6, Пафос', city: 'Пафос, Кипр' }, want: false },
  // без города — решать нечего
  { name: 'no city', src: { venue: '', address: 'Никосия, Кипр' }, want: false },
  // адрес из одной страны: в запросе остаётся только город (части строятся и по city)
  { name: 'country-only address -> city', src: { venue: '', address: 'Кипр', city: 'Никосия, Кипр' }, want: true },
];

let fail = 0;
for (const c of cases) {
  const got = geoQueryCityOnly(c.src, geoQueryParts(c.src).parts);
  const ok = got === c.want;
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}: got ${got}, want ${c.want}`);
}
console.log(fail ? `ПРОВАЛ ${fail}/${cases.length}` : `ВСЕ ${cases.length}/${cases.length}`);
process.exit(fail ? 1 : 0);
