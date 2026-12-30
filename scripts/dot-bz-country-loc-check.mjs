// Юнит «страна вместо площадки у cyprus.bz = страница серии, пропуск» (класс 30.12.2026).
// Реальный JSON-LD страницы bz 41be «The Cat in the Hat»: location = {name:'Cyprus',
// address:{addressLocality:'Cyprus', addressCountry:'CY'}} без улицы — город и пин
// такой странице брать неоткуда (сборщик ставил «Пафос» и пин-заглушку страны).
import { bzCountryOnlyLocation } from './collect-cyprus.mjs';

const cases = [
  // реальный фикстур страницы серии bz 41be — пропуск
  { name: 'bz 41be country stub', loc: { name: 'Cyprus', address: { addressLocality: 'Cyprus', addressCountry: 'CY' } }, want: true },
  // только имя страны, адреса нет
  { name: 'name only Cyprus', loc: { name: 'Cyprus' }, want: true },
  // Кипр по-русски
  { name: 'ru country', loc: { name: 'Кипр', address: { addressLocality: 'Кипр' } }, want: true },
  // греческая страна
  { name: 'greek country', loc: { name: 'Κύπρος', address: { addressLocality: 'Κύπρος' } }, want: true },
  // настоящая площадка (Markideio) — не трогать
  { name: 'real venue', loc: { name: 'Markideio Theatre', address: { addressLocality: 'Paphos', streetAddress: 'Andrea Geroudi 6' } }, want: false },
  // площадка без улицы, но с городом — не страна
  { name: 'venue no street', loc: { name: 'Ammochostos Cultural Center', address: { addressLocality: 'Famagusta' } }, want: false },
  // страна в имени, но есть улица — это площадка
  { name: 'country name with street', loc: { name: 'Cyprus Market', address: { addressLocality: 'Cyprus', streetAddress: 'Ayiou Georgiou 4' } }, want: false },
  // пустой/отсутствующий location — не наше правило
  { name: 'empty loc', loc: {}, want: false },
  { name: 'null loc', loc: null, want: false },
];

let fail = 0;
for (const c of cases) {
  const got = bzCountryOnlyLocation(c.loc);
  if (got !== c.want) {
    fail++;
    console.log(`FAIL ${c.name}: got ${got}, want ${c.want}`);
  }
}
console.log(`${cases.length - fail}/${cases.length}`);
if (fail) process.exit(1);
