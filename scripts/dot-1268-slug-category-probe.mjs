#!/usr/bin/env node
// Зонд класса «один слаг/название — разные категории» по локальному снимку витрины.
// 0 запросов к базе. CONTROL=1 подмешивает синтетическую группу.
import fs from 'node:fs';
import path from 'node:path';

const FILE = process.env.SNAPSHOT || 'public/data/events-full.json';
const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const cards = raw.cards || raw.events || [];
console.log(`снимок: ${path.basename(FILE)} generated_at ${raw.generated_at || raw.meta?.generated_at || '?'} карточек ${cards.length}`);

const bySlug = new Map();
const byTitle = new Map();
const key = (c) => (c.slug_ru || c.slug_en || '').trim();
const tkey = (c) => `${(c.title_ru || c.title || '').trim().toLowerCase()}|${(c.city || '').trim().toLowerCase()}`;

for (const c of cards) {
  const s = key(c);
  if (s) {
    if (!bySlug.has(s)) bySlug.set(s, []);
    bySlug.get(s).push(c);
  }
  const t = tkey(c);
  if (t !== '|') {
    if (!byTitle.has(t)) byTitle.set(t, []);
    byTitle.get(t).push(c);
  }
}

function groups(map, label) {
  const out = [];
  for (const [k, arr] of map) {
    if (arr.length < 2) continue;
    const cats = new Set(arr.map((c) => c.category_id ?? null));
    if (cats.size > 1) out.push({ k, arr, cats: [...cats] });
  }
  console.log(`${label}: групп с разными категориями ${out.length}`);
  for (const g of out) {
    console.log(`  ${g.k} -> ${g.arr.length} карточек, категории: ${g.cats.join(', ')}`);
    for (const c of g.arr) {
      console.log(`    ${String(c.id).slice(0, 8)} cat=${c.category_id} ${c.start_date}..${c.end_date || '-'} ${(c.title_ru || c.title || '').slice(0, 60)}`);
    }
  }
  return out.length;
}

// сравнение по ПРЕФИКСУ uuid в снимке (id полный, но берём как есть)
const a = groups(bySlug, 'ОДИН СЛАГ');
const b = groups(byTitle, 'ОДНО НАЗВАНИЕ+ГОРОД');

if (process.env.CONTROL === '1') {
  const base = cards[0] || { id: 'ctl' };
  const bySlug2 = new Map();
  bySlug2.set('ctl-slug', [
    { ...base, id: 'ctl-1', slug_ru: 'ctl-slug', category_id: 'festival' },
    { ...base, id: 'ctl-2', slug_ru: 'ctl-slug', category_id: 'theatre' },
  ]);
  const cnt = groups(bySlug2, 'КОНТРОЛЬ (синтетика)');
  console.log(cnt >= 1 ? 'КОНТРОЛЬ: PASS' : 'КОНТРОЛЬ: FAIL (слепой зонд)');
  process.exit(cnt >= 1 ? 0 : 5);
}
process.exit(a > 0 || b > 0 ? 4 : 0);
