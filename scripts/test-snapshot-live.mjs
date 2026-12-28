/**
 * Сквозной тест сборщика снапшота на локальной заглушке Supabase (без сети и
 * без реальной базы). Проверяет то, что нельзя проверить юнитом:
 *  1) живой режим: RPC list_active_events с пагинацией → events-full.json с
 *     описаниями и фото, id совпадают с events.json (облегчённый RPC);
 *  2) имитацию 402: RPC закрыт → снимок берётся с «прода» (URL-заглушка) и
 *     страницы не остаются без описания/фото;
 *  3) обязательную строку лога «[snapshot] карточек N, с описанием X, с фото Y,
 *     режим: live|prod|fallback» и meta в обоих файлах.
 *
 * Запуск: node --test scripts/test-snapshot-live.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'build-events-snapshot.mjs');
const PAGE = 1000;
const LIVE_COUNT = PAGE + 3; // вторая страница короче лимита — проверка пагинации

let prodFullPayload = null; // «опубликованный» полный снимок с прода
let stubMode = 'live'; // live | 402

function richRow(i) {
  const id = `11111111-0000-4000-8000-${String(i).padStart(12, '0')}`;
  return {
    id,
    title: `Событие ${i}`,
    title_ru: `Событие ${i}`,
    title_en: `Event ${i}`,
    description_ru: `Описание события ${i}. `.repeat(20), // ~400 знаков
    description_en: `Event ${i} description. `.repeat(20),
    photos: i % 40 === 0 ? [] : [`photos/${id}.jpg`], // ~97,5 % с фото
    website: `https://example.com/${i}`,
    city: i % 2 ? 'Бали' : 'Дананг',
    country: 'Индонезия',
    address: `Улица ${i}`,
    lat: -8.65,
    lng: 115.21,
    start_date: '2026-12-10',
    end_date: null,
    start_time: '19:00:00',
    end_time: null,
    recurrence: null,
    price: 500000,
    currency: 'IDR',
    donation: false,
    category_id: 'party',
    source_lang: 'ru',
    slug_ru: `sobytie-${i}`,
    slug_en: `event-${i}`,
    status: 'active',
  };
}

/** Облегчённый RPC: 23 поля, без description/photos/website — как в проде. */
function cardRow(i) {
  const row = richRow(i);
  const { description_ru, description_en, description, photos, website, ...rest } = row;
  return rest;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Content-Type', 'application/json');

  if (stubMode === '402' && url.pathname.startsWith('/rest/v1/')) {
    res.statusCode = 402;
    res.end(JSON.stringify({ message: 'Service for this project is restricted: exceed_egress_quota' }));
    return;
  }
  if (url.pathname === '/rest/v1/rpc/list_active_events') {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? PAGE);
    const rows = [];
    for (let i = offset; i < Math.min(LIVE_COUNT, offset + limit); i += 1) rows.push(richRow(i));
    res.end(JSON.stringify(rows));
    return;
  }
  if (url.pathname === '/rest/v1/rpc/list_active_event_cards') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let paging = {};
      try {
        paging = JSON.parse(body || '{}');
      } catch {
        paging = {};
      }
      const offset = Number(paging.p_offset ?? url.searchParams.get('offset') ?? 0);
      const limit = Number(paging.p_limit ?? url.searchParams.get('limit') ?? PAGE);
      const rows = [];
      for (let i = offset; i < Math.min(LIVE_COUNT, offset + limit); i += 1) rows.push(cardRow(i));
      res.end(JSON.stringify(rows));
    });
    return;
  }
  if (url.pathname === '/rest/v1/categories') {
    res.end(JSON.stringify([{ id: 'party', name_ru: 'Вечеринки', name_en: 'Parties', emoji: '🎉' }]));
    return;
  }
  if (url.pathname === '/data/events-full.json') {
    if (!prodFullPayload) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    res.end(JSON.stringify(prodFullPayload));
    return;
  }
  res.statusCode = 404;
  res.end('{}');
});

function runBuilder(outDir, base) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      VITE_SUPABASE_URL: base,
      VITE_SUPABASE_ANON_KEY: 'test-key',
      SUPABASE_URL: base,
      SNAPSHOT_OUT_DIR: outDir,
      SNAPSHOT_SKIP_AUX: '1',
      SNAPSHOT_PROD_FULL_URL: `${base}/data/events-full.json`,
      SNAPSHOT_PROD_EVENTS_URL: `${base}/data/events-full.json`,
      // Кэш текстов пишем рядом с тестовым снимком, а не в scripts/data
      // репозитория: тест не должен менять отслеживаемые файлы.
      EVENT_TEXTS_CACHE: join(outDir, 'event-texts.json.gz'),
    };
    delete env.SUPABASE_SERVICE_ROLE;
    const child = spawn(process.execPath, [SCRIPT], { cwd: ROOT, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', () => resolve(out));
  });
}

test('снапшот: живой режим, 402-режим и meta', async (t) => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dirs = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'snapshot-test-'));
    dirs.push(dir);
    return dir;
  };
  t.after(() => {
    server.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  // --- 1. Живой режим -------------------------------------------------------
  stubMode = 'live';
  const liveDir = makeDir();
  const liveLog = await runBuilder(liveDir, base);
  const liveFull = JSON.parse(readFileSync(join(liveDir, 'events-full.json'), 'utf8'));
  const liveActive = JSON.parse(readFileSync(join(liveDir, 'events.json'), 'utf8'));

  assert.match(liveLog, /\[snapshot\] карточек \d+, с описанием \d+, с фото \d+, режим: live/);
  assert.equal(liveFull.mode, 'live');
  assert.equal(liveFull.count, LIVE_COUNT);
  assert.equal(liveFull.meta.degraded, false);
  assert.deepEqual(liveFull.meta.missing, []);

  // id совпадают с облегчённым RPC — расхождений 0 (ТЗ, критерий 1)
  const fullIds = new Set(liveFull.cards.map((c) => c.id));
  const activeIds = new Set(liveActive.cards.map((c) => c.id));
  assert.equal(fullIds.size, activeIds.size);
  for (const id of activeIds) assert.ok(fullIds.has(id), `id ${id} потерян`);
  // title обязателен — без него пре-рендер не пишет ни одной активной страницы
  assert.equal(liveFull.cards.filter((c) => typeof c.title === 'string').length, LIVE_COUNT);

  // ≥95 % карточек с описанием и фото, у которых они есть в RPC
  const withDesc = liveFull.cards.filter((c) => c.description_ru || c.description_en).length;
  const withPhoto = liveFull.cards.filter((c) => Array.isArray(c.photos) && c.photos.length).length;
  assert.ok(withDesc / LIVE_COUNT >= 0.95, `описание у ${withDesc}`);
  assert.ok(withPhoto / LIVE_COUNT >= 0.95, `фото у ${withPhoto}`);

  // meta в обоих файлах одинаковая
  assert.deepEqual(liveActive.meta, liveFull.meta);
  // SPA-файл не потяжелел тяжёлыми полями: website/description* в карточках нет.
  // photos — ЕСТЬ (2026-12-29): карточка после клика по пину должна показать
  // превью сразу, не дожидаясь get_public_event (из РФ этот RPC идёт 3-10 с,
  // и полоса фото всё это время висела серым скелетом). Стоимость — URL фото
  // (1 строка на карточку, ~+40 КБ gzip на общий снимок).
  const firstCard = liveActive.cards[0];
  for (const key of ['website', 'description_ru', 'description_en']) {
    assert.equal(firstCard[key], undefined, `в events.json появилось поле ${key}`);
  }
  assert.ok(Array.isArray(firstCard.photos), 'photos в events.json должен быть массивом');

  // «Прод» для второго прогона — реальный результат живой сборки.
  prodFullPayload = liveFull;

  // --- 2. Имитация 402 ------------------------------------------------------
  stubMode = '402';
  const errDir = makeDir();
  const errLog = await runBuilder(errDir, base);
  const errFull = JSON.parse(readFileSync(join(errDir, 'events-full.json'), 'utf8'));
  const errActive = JSON.parse(readFileSync(join(errDir, 'events.json'), 'utf8'));

  assert.match(errLog, /режим: prod/);
  assert.equal(errFull.mode, 'prod');
  assert.equal(errFull.count, LIVE_COUNT);
  assert.equal(errFull.cards.filter((c) => c.description_ru).length, LIVE_COUNT);
  assert.equal(errFull.cards.filter((c) => c.photos?.length).length, withPhoto);
  assert.deepEqual(errFull.meta.missing, []);
  assert.equal(errFull.meta.degraded, true, 'аварийная сборка обязана быть помечена');
  assert.deepEqual(errActive.meta, errFull.meta);
  assert.ok(existsSync(join(errDir, 'events.json')));
});
