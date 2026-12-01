import fs from 'fs';

const src = fs.readFileSync('scripts/seo-prerender.mjs', 'utf8');
const start = src.indexOf('function catCellFacts(');
const braceStart = src.indexOf('{', start);
let depth = 0;
let end = -1;
for (let j = braceStart; j < src.length; j++) {
  if (src[j] === '{') depth++;
  else if (src[j] === '}') {
    depth--;
    if (depth === 0) {
      end = j + 1;
      break;
    }
  }
}
const fnText = src.slice(start, end);

const stubs = `
const catTopVenues = () => [];
const catShortName = (s) => s;
const catShortText = (s) => s;
const catVenueOf = () => '';
`;
const catCellFacts = new Function(stubs + fnText + '\nreturn catCellFacts;')();

const mk = (o) => ({ ev: o, date: o.start_date || '2026-12-05' });
const cases = [
  { name: 'одна известная валюта VND', items: [mk({ price: 200000, currency: 'vnd' }), mk({ price: 50000, currency: 'VND' })], exp: { currency: 'VND', from: 50000, to: 200000, mixed: false } },
  { name: 'валюта неизвестна', items: [mk({ price: 200000, currency: null }), mk({ price: 100, currency: '' })], exp: { currency: '', from: null, to: null, mixed: true } },
  { name: 'смесь VND+EUR', items: [mk({ price: 200000, currency: 'vnd' }), mk({ price: 40, currency: 'eur' })], exp: { currency: '', from: null, to: null, mixed: true } },
  { name: 'часть без валюты', items: [mk({ price: 200000, currency: 'vnd' }), mk({ price: 500, currency: null })], exp: { currency: '', from: null, to: null, mixed: true } },
  { name: 'всё бесплатно', items: [mk({ price: null, donation: false }), mk({ price: 0 })], exp: { currency: '', from: null, to: null, mixed: false } },
  { name: 'одна цена EUR', items: [mk({ price: 15, currency: 'eur' })], exp: { currency: 'EUR', from: 15, to: 15, mixed: false } },
];
let pass = 0;
for (const c of cases) {
  const f = catCellFacts(c.items, 'ru');
  const ok = f.currency === c.exp.currency && f.priceFrom === c.exp.from && f.priceTo === c.exp.to && !!f.priceMixed === c.exp.mixed;
  if (ok) pass++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}: currency=${JSON.stringify(f.currency)} from=${f.priceFrom} to=${f.priceTo} mixed=${!!f.priceMixed}`);
}
console.log(`CASES ${pass}/${cases.length}`);
process.exit(pass === cases.length ? 0 : 1);
