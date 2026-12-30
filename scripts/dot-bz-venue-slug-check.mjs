// Юнит «слаг площадки bz только из СВОЕЙ части страницы» (класс 30.12.2026).
// Фикстуры: реальные страницы bz (4258 Saura Villa, 4281 Papoutsa, 41be Cat in the Hat) —
// у всех своей площадки нет, /venue/<слаг> есть только в блоке «Похожие» (чужие события).
import { readFileSync } from 'node:fs';
import { bzVenueSlug } from './collect-cyprus.mjs';

const SCR = 'C:/Users/armag/AppData/Local/hermes/cache/scratch';
const fx = {
  saura: { p: `${SCR}/dot1895/bz4258.html`, name: 'Saura Villa' },
  papoutsa: { p: `${SCR}/dot1882/bz.html`, name: 'Agios Theodoros village' },
  cat: { p: `${SCR}/dot1875/bz41be.html`, name: '' },
};

const own = `<div><span>Площадка</span><a href="/ru/venue/ktima-camelot-nicosia">Ktima Camelot</a></div>`
  + `<section>Похожие события</section><a href="/venue/club-teez-nicosia">x</a>`;
const translit = `<a href="/ru/venue/dusty-munky-bar">Дасти Манки</a><section>Похожие</section>`;
const neighbourOnly = `<div>Площадка</div><section>Похожие события</section><a href="/venue/club-teez-nicosia">x</a>`;
const noName = `<a href="/ru/venue/st-george-s-square">площадь</a>`;

const cases = [
  { name: 'bz 4258 Saura Villa — чужой слаг соседа отклонён', got: () => bzVenueSlug(readFileSync(fx.saura.p, 'utf8'), fx.saura.name), want: null },
  { name: 'bz 4281 Papoutsa — чужой слаг отклонён', got: () => bzVenueSlug(readFileSync(fx.papoutsa.p, 'utf8'), fx.papoutsa.name), want: null },
  { name: 'bz 41be Cat in the Hat — чужой слаг отклонён', got: () => bzVenueSlug(readFileSync(fx.cat.p, 'utf8'), ''), want: null },
  { name: 'свой слаг в блоке площадки принят', got: () => bzVenueSlug(own, 'Ktima Camelot'), want: 'ktima-camelot-nicosia' },
  { name: 'кириллица площадки ↔ латинский слаг', got: () => bzVenueSlug(translit, 'Дасти Манки Бар'), want: 'dusty-munky-bar' },
  { name: 'слаг только после «Похожие» — null', got: () => bzVenueSlug(neighbourOnly, 'Saura Villa'), want: null },
  { name: 'имя неизвестно, ссылка своя до «Похожие» — принят', got: () => bzVenueSlug(noName, ''), want: 'st-george-s-square' },
  { name: 'пустой html — null', got: () => bzVenueSlug('', 'X'), want: null },
];

let fail = 0;
for (const c of cases) {
  let g;
  try { g = c.got(); } catch (e) { g = `ERR ${e.message}`; }
  if (g !== c.want) { fail++; console.log(`FAIL ${c.name}: got ${g}, want ${c.want}`); }
}
console.log(`${cases.length - fail}/${cases.length}`);
if (fail) process.exit(1);
