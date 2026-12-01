import fs from 'fs';

const snap = JSON.parse(fs.readFileSync('public/data/events.json', 'utf8'));
const evs = Array.isArray(snap) ? snap : snap.cards || []
const TODAY = '2026-12-01';

const dist = (a, b) => {
  const R = 6371, r = (x) => (x * Math.PI) / 180;
  const dLat = r(a[0] - b[0]), dLng = r(a[1] - b[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

// группы как в catCell: city + category_id, только предстоящие
const groups = new Map();
for (const e of evs) {
  const last = e.end_date || e.start_date;
  if (!last || last < TODAY) continue;
  const key = `${e.city || ''}|${e.category_id || ''}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(e);
}

let gTotal = 0, gPriced = 0, gUnknownOnly = 0, gMixed = 0, gSingleKnown = 0;
const examples = { unknown: [], mixed: [] };
for (const [key, list] of groups) {
  gTotal++;
  const priced = list.filter((e) => e.price != null && Number(e.price) > 0);
  if (!priced.length) continue;
  gPriced++;
  const cur = new Set(priced.map((e) => (typeof e.currency === 'string' && e.currency ? e.currency.toUpperCase() : '')));
  if (cur.size === 1 && cur.has('')) { gUnknownOnly++; if (examples.unknown.length < 5) examples.unknown.push([key, priced.length]); }
  else if (cur.has('') || cur.size > 1) { gMixed++; if (examples.mixed.length < 5) examples.mixed.push([key, [...cur].join('/'), priced.length]); }
  else gSingleKnown++;
}
console.log(JSON.stringify({ cards: evs.length, groups: gTotal, groupsWithPrice: gPriced, gSingleKnown, gUnknownOnly, gMixed, examples }, null, 1));
