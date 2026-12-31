// Юнит «пин карточки с афиши города bz: ссылка площадки из HTML карточки списка».
// Класс 31.12.2026: у афиши /events/<город> в JSON-LD списка geo НЕТ, поэтому карточки
// садились на центровую константу города («Queen of Soul & Motown», Octagon — 7.8 км
// от Фамагусты, точка площадки в JSON-LD её страницы).
import { readFileSync } from 'node:fs';
import { bzCityVenueSlugs } from './collect-cyprus.mjs';

const FX = 'C:/Users/armag/AppData/Local/hermes/cache/scratch/dot1903/bzcityfam.html';
const real = readFileSync(FX, 'utf8');
const realMap = bzCityVenueSlugs(real);

const html = (t, slug, name = 'X') => `<h3 class="a">${t}</h3><p data-public-event-card-location="true" class="x"><a class="y" href="/venue/${slug}" data-discover="true">${name}</a>, <span>Famagusta</span></p>`;

const cases = [
  { name: 'реальная афиша Фамагусты: Octagon найден по названию события', got: () => realMap.get('queen of soul & motown with monica george'), want: 'octagon' },
  { name: 'реальная афиша: сущности &amp; раскодированы', got: () => [...realMap.keys()].some((k) => k.includes('&amp;')), want: false },
  { name: 'реальная афиша: ссылок площадок ≥10', got: () => realMap.size >= 10, want: true },
  { name: 'свой слаг из карточки списка', got: () => bzCityVenueSlugs(html('Концерт', 'st-george-s-square', 'Площадь')).get('концерт'), want: 'st-george-s-square' },
  { name: 'две карточки — две площадки', got: () => { const m = bzCityVenueSlugs(html('A', 'one') + html('B', 'two')); return `${m.get('a')}|${m.get('b')}`; }, want: 'one|two' },
  { name: 'карточка без ссылки площадки — не попадает', got: () => bzCityVenueSlugs('<h3>Без места</h3><p data-public-event-card-location="true">Famagusta</p>').size, want: 0 },
  { name: 'пустой html — пустая карта', got: () => bzCityVenueSlugs('').size, want: 0 },
  { name: 'ссылка /venue/ вне карточки списка не берётся', got: () => bzCityVenueSlugs('<a href="/venue/octagon">Octagon</a>').size, want: 0 },
];

let fail = 0;
for (const c of cases) {
  let g;
  try { g = c.got(); } catch (e) { g = `ERR ${e.message}`; }
  if (g !== c.want) { fail++; console.log(`FAIL ${c.name}: got ${g}, want ${c.want}`); }
}
console.log(`${cases.length - fail}/${cases.length}`);
if (fail) process.exit(1);
