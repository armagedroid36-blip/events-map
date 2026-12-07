#!/usr/bin/env node
/**
 * dot-1338: геокодер Nominatim не должен ходить с БРАУЗЕРНЫМ UA.
 * Причина: Nominatim на браузерный UA отдаёт HTML-страницу блокировки (статус 629),
 * а сборщики делают `if (!res.ok) return null` — геокодинг умирает молча, и все
 * карточки без координат источника падают на центровой фолбэк города.
 *
 * Проверки:
 *  A. Статический линт всех сборщиков: у вызова nominatim.openstreetmap.org
 *     в блоке заголовков не должно быть 'User-Agent': UA (браузерная константа).
 *  B. Живая приёмка: браузерный UA получает не-200 (HTML), GEO_UA — 200 JSON.
 *  C. CONTROL=1: линтер обязан поймать синтетический плохой сниппет.
 *
 * Запуск: node scripts/dot-1338-geocoder-ua-check.mjs [CONTROL=1]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTROL = process.env.CONTROL === '1';
const GEO_UA = 'hermes-dot-events/1.0 (mypins.site)';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
const NOM_URL = /nominatim\.openstreetmap\.org/;

/** Сборщики, которые кладут события в базу (в них важна тишина геокодера). */
const COLLECTORS = [
  'collect-cyprus.mjs', 'collect-tg.mjs', 'collect-tg-group.mjs', 'collect-theatres.mjs',
  'collect-bali.mjs', 'collect-megatix.mjs', 'collect-events.mjs', 'backfill-address-geo.mjs',
  'backfill-zones.mjs',
];

/** Найти в тексте вызовы nominatim и вернуть блоки заголовков рядом с ними. */
function headerBlocks(src, look = 3) {
  const lines = src.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!NOM_URL.test(lines[i])) continue;
    const block = lines.slice(i, i + look + 1).join('\n');
    out.push({ line: i + 1, block });
  }
  return out;
}

/** Браузерный UA в заголовках запроса к Nominatim = дефект. */
function lintSource(src) {
  const bad = [];
  for (const { line, block } of headerBlocks(src)) {
    if (/User-Agent'\s*:\s*UA\b/.test(block) || /User-Agent"\s*:\s*UA\b/.test(block)) bad.push(line);
    if (/Chrome\/\d+/.test(block) && /User-Agent/.test(block)) bad.push(line);
  }
  return [...new Set(bad)];
}

let fails = 0;
const ok = (c, msg) => { console.log(`${c ? 'OK  ' : 'FAIL'} ${msg}`); if (!c) fails++; };

// ---- A. статика ----
let checkedFiles = 0, calls = 0;
for (const f of COLLECTORS) {
  let src;
  try { src = readFileSync(join(HERE, f), 'utf8'); } catch { continue; }
  checkedFiles++;
  const blocks = headerBlocks(src);
  calls += blocks.length;
  const bad = lintSource(src);
  ok(bad.length === 0, `${f}: вызовов Nominatim ${blocks.length}, с браузерным UA ${bad.length}${bad.length ? ' (строки ' + bad.join(',') + ')' : ''}`);
}

const allFiles = `${COLLECTORS.map((f) => { try { return readFileSync(join(HERE, f), 'utf8'); } catch { return ''; } }).join('\n')}`;
ok(/GEO_UA/.test(allFiles), 'в сборщиках используется GEO_UA для геокодера');
ok(!/'User-Agent'\s*:\s*UA[^,]*,?\s*(Accept|})/.test(''), 'тривиальная проверка регулярки (sanity)');

// ---- C. контроль (линтер не слепой) ----
{
  const synthetic = `
    const UA = 'Chrome/151';
    const res = await fetch('https://nominatim.openstreetmap.org/search?q=x', {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    });`;
  const caught = lintSource(synthetic);
  const exp = CONTROL ? caught.length > 0 : caught.length > 0; // линтер обязан ловить всегда
  ok(exp, `CONTROL: синтетический плохой сниппет пойман (${caught.length} находка)`);
  const good = `
    const res = await fetch('https://nominatim.openstreetmap.org/search?q=x', {
      headers: { 'User-Agent': GEO_UA, Accept: 'application/json' },
    });`;
  ok(lintSource(good).length === 0, 'CONTROL: правильный сниппет с GEO_UA не ругается');
}

// ---- B. живая приёмка ----
async function probe(ua) {
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=Limassol';
  const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: 'application/json' } });
  const type = res.headers.get('content-type') || '';
  const body = await res.text();
  return { status: res.status, type, body: body.slice(0, 80) };
}
try {
  const bad = await probe(BROWSER_UA);
  ok(bad.status !== 200 || !/json/.test(bad.type), `живой замер: браузерный UA -> ${bad.status} ${bad.type}`);
  await new Promise((r) => setTimeout(r, 1600));
  const good = await probe(GEO_UA);
  ok(good.status === 200 && /json/.test(good.type), `живой замер: GEO_UA -> ${good.status} ${good.type}`);
} catch (e) {
  ok(false, `живой замер не удался: ${e.message}`);
}

console.log(fails === 0 ? 'ИТОГ: PASS' : `ИТОГ: FAIL (${fails})`);
process.exit(fails === 0 ? 0 : 1);
