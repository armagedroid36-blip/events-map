#!/usr/bin/env node
/**
 * dot-1243: вес снимка витрины по ПОЛЯМ — где лежит трафик карточки.
 *
 * Зачем: первая загрузка главной ≈419 КБ (замер 1242). Следующий очевидный
 * резерв — дубли названий (title/title_ru/title_en, 38% raw). Этот сенсор
 * отвечает ДО любой правки контракта: сколько реально весит каждое поле в
 * gzip и что даёт дедупликация. Считается на живом снимке прода, база не
 * нужна (под 402 работает).
 *
 * Запуск:  node scripts/dot-1243-snapshot-field-weight.mjs
 *          CONTROL=1 node ...   — самопроверка (подменяет поле и ждёт сдвиг)
 */
import zlib from 'node:zlib';

const URL_EVENTS = process.env.SNAPSHOT_URL || 'https://mypins.site/data/events.json';
const gz = (o) => zlib.gzipSync(Buffer.from(JSON.stringify(o)), { level: 9 }).length;

function dedupNames(cards) {
  let droppedRu = 0;
  let droppedEn = 0;
  const out = cards.map((c) => {
    const o = { ...c };
    if (typeof o.title === 'string' && o.title.trim()) {
      if (o.title_ru === o.title) { delete o.title_ru; droppedRu += 1; }
      if (o.title_en === o.title) { delete o.title_en; droppedEn += 1; }
      else if (o.title_ru && o.title_en === o.title_ru) { delete o.title_en; droppedEn += 1; }
    }
    return o;
  });
  return { out, droppedRu, droppedEn };
}

const res = await fetch(URL_EVENTS, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`HTTP ${res.status} на ${URL_EVENTS}`);
const doc = await res.json();
const cards = Array.isArray(doc.cards) ? doc.cards : [];
if (cards.length < 100) throw new Error(`подозрительный снимок: карточек ${cards.length}`);

const base = gz(doc);
const baseRaw = Buffer.byteLength(JSON.stringify(doc));
console.log(`снимок: ${cards.length} карточек, ${(baseRaw / 1024).toFixed(0)} КБ raw, ${(base / 1024).toFixed(1)} КБ gzip, generated_at ${doc.generated_at || '?'}`);

const fields = Object.keys(cards[0] || {});
const rows = [];
for (const f of fields) {
  const copy = { ...doc, cards: cards.map((c) => { const o = { ...c }; delete o[f]; return o; }) };
  rows.push([f, base - gz(copy)]);
}
rows.sort((a, b) => b[1] - a[1]);
console.log('\nвес поля в gzip (байт) — сколько экономит удаление:');
for (const [f, d] of rows) console.log(String(d).padStart(6), f);

const { out, droppedRu, droppedEn } = dedupNames(cards);
const after = gz({ ...doc, cards: out });
console.log(`\nдедуп названий: title_ru убрано ${droppedRu}, title_en убрано ${droppedEn}`);
console.log(`gzip ${base} → ${after} (−${base - after} б, ${(((base - after) / base) * 100).toFixed(1)}%)`);

// Городские снимки: потолок 300 карточек режет хвост города (сортировка по дате).
const LIMIT = 300;
const cityKey = (city) => {
  const s = String(city || '').toLowerCase();
  if (/никосия|nicosia|lefkos|strovolos|latsia/.test(s)) return 'nicosia';
  if (/лимасол|limassol|lemesos/.test(s)) return 'limassol';
  if (/ларнака|larnaca|larnaka/.test(s)) return 'larnaca';
  if (/пафос|paphos|pafos|peyia|kouklia/.test(s)) return 'paphos';
  return null;
};
const per = {};
for (const c of cards) { const k = cityKey(c.city); if (k) per[k] = (per[k] || 0) + 1; }
console.log('\nгород в общем снимке → сколько не влезает в city-файл (потолок 300):');
for (const [k, n] of Object.entries(per)) console.log(k, n, '→ вне файла', Math.max(0, n - LIMIT));

if (process.env.CONTROL === '1') {
  // Контроль: добавляем к каждой третьей карточке тяжёлое поле — вес обязан вырасти,
  // а удаление этого поля — вернуть прежний. Иначе сенсор слеп (меряет не то).
  const fat = cards.map((c, i) => (i % 3 === 0 ? { ...c, __probe: 'x'.repeat(200) } : c));
  const withFat = gz({ ...doc, cards: fat });
  const withoutFat = gz({ ...doc, cards: fat.map((c) => { const o = { ...c }; delete o.__probe; return o; }) });
  const ok = withFat > base && withoutFat === base;
  console.log(`\nКОНТРОЛЬ: с пробой ${withFat} > ${base}, без пробы ${withoutFat} == ${base} ⇒ ${ok ? 'PASS' : 'FAIL'}`);
  if (!ok) process.exit(4);
}
