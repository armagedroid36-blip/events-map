/**
 * Юнит durable-кэша текстов событий (scripts/event-texts-cache.mjs).
 *
 * Проверяем ровно то, из-за чего терялись описания на проде: пустое значение
 * не должно затирать сохранённый текст, запись не должна исчезать из файла,
 * описание не должно раздувать артефакт или, наоборот, обрезаться в огрызок.
 *
 * Запуск: node --test scripts/test-event-texts-cache.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TEXT_CACHE_MAX,
  TEXT_CACHE_MIN,
  clampText,
  loadCache,
  mergeCards,
  mergeRows,
  refresh,
  writeCache,
} from './event-texts-cache.mjs';

const LONG = 'Оригинальное описание события. '.repeat(60); // ~1900 знаков

test('mergeCards: пустое описание карточки заполняется из кэша', () => {
  const cache = {
    'evt-1': { d: 'текст', d_ru: 'русский текст', d_en: 'english text', w: 'https://e.com/1' },
  };
  const [card] = mergeCards(
    [{ id: 'evt-1', title: 'Событие', description: '', description_ru: '  ', description_en: '' }],
    cache,
  );
  assert.equal(card.description_ru, 'русский текст');
  assert.equal(card.description_en, 'english text');
  assert.equal(card.website, 'https://e.com/1');
  assert.equal(card.title, 'Событие', 'остальные поля не трогаем');
});

test('mergeCards: живой текст не затирается кэшем («не понижать»)', () => {
  const cache = { 'evt-1': { d_ru: 'короткий старый текст' } };
  const [card] = mergeCards([{ id: 'evt-1', description_ru: 'свежий текст из базы' }], cache);
  assert.equal(card.description_ru, 'свежий текст из базы');
  assert.equal(card.description, undefined, 'пустое поле кэша не пишем');
});

test('clampText: cap 600 и не ниже 200', () => {
  const cut = clampText(LONG);
  assert.ok(cut.length <= TEXT_CACHE_MAX, `длина ${cut.length}`);
  assert.ok(cut.length >= TEXT_CACHE_MIN, `длина ${cut.length}`);
  // Короткое описание не трогаем вовсе: 200 — это минимум при обрезке,
  // а не порог, ниже которого текст выбрасывается.
  const short = 'Короткое описание события на 40 знаков.';
  assert.equal(clampText(short), short);
  assert.equal(clampText('  строка\n\nс   переносами  '), 'строка с переносами');
  assert.equal(clampText(''), '');
  assert.equal(clampText(null), '');
});

test('mergeRows: пустые значения не создают и не затирают запись', () => {
  const base = mergeRows({}, [{ id: 'evt-1', description_ru: 'живой текст' }]);
  assert.equal(base.cache['evt-1'].d_ru, 'живой текст');
  assert.equal(base.added, 1);

  const empty = mergeRows(base.cache, [
    { id: 'evt-2', description: '', description_ru: null, description_en: '   ' },
  ]);
  assert.equal(empty.cache['evt-2'], undefined, 'запись без описания не создаётся');
  assert.equal(empty.added, 0);

  const wiped = mergeRows(base.cache, [{ id: 'evt-1', description_ru: '' }]);
  assert.equal(wiped.cache['evt-1'].d_ru, 'живой текст', 'пустое не затирает текст');
  assert.equal(wiped.updated, 0);
});

test('mergeRows: запись не теряется, текст обновляется длиннее/по updated_at', () => {
  const first = mergeRows({}, [
    { id: 'evt-1', description_ru: LONG, updated_at: '2026-12-01T00:00:00Z' },
    { id: 'evt-2', description_ru: 'второе', updated_at: '2026-12-01T00:00:00Z' },
  ]);
  // База отдала только evt-1 с более коротким, но свежим текстом.
  const second = mergeRows(first.cache, [
    { id: 'evt-1', description_ru: 'свежее, но короче', updated_at: '2026-12-03T00:00:00Z' },
  ]);
  assert.ok(second.cache['evt-2'], 'запись пропавшая из выдачи осталась в кэше');
  assert.equal(second.cache['evt-1'].d_ru, 'свежее, но короче', 'свежий updated_at побеждает');
  assert.equal(second.cache['evt-1'].d_ru.length <= TEXT_CACHE_MAX, true);
});

test('mergeRows: длинный текст обрезается, короткий не понижается', () => {
  const { cache } = mergeRows({}, [{ id: 'evt-1', description: LONG }]);
  assert.ok(cache['evt-1'].d.length <= TEXT_CACHE_MAX);
  assert.ok(cache['evt-1'].d.length >= TEXT_CACHE_MIN);

  const { cache: again } = mergeRows(cache, [{ id: 'evt-1', description: 'обрывок' }]);
  assert.equal(again['evt-1'].d, cache['evt-1'].d, 'короткий текст без updated_at не понижает');
});

test('mergeRows идемпотентен', () => {
  const rows = [
    { id: 'evt-1', description_ru: LONG, website: 'https://e.com/1', updated_at: '2026-12-03T10:00:00Z' },
    { id: 'evt-2', description_en: 'english', updated_at: '2026-12-03T10:00:00Z' },
  ];
  const once = mergeRows({}, rows);
  const twice = mergeRows(once.cache, rows);
  assert.equal(twice.added, 0);
  assert.equal(twice.updated, 0);
  assert.deepEqual(twice.cache, once.cache);
});

test('writeCache/loadCache: gz-файл переживает раунд-трип, пустышки не пишутся', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texts-cache-'));
  const file = path.join(dir, 'event-texts.json.gz');
  try {
    const { cache } = mergeRows({}, [
      { id: 'evt-2', description_ru: 'второй' },
      { id: 'evt-1', description: 'первый', website: 'https://e.com/1' },
      { id: 'evt-3', description: '' },
    ]);
    const stats = writeCache(cache, file);
    assert.equal(stats.count, 2);
    assert.ok(fs.statSync(file).size > 0);
    assert.deepEqual(loadCache(file), {
      'evt-1': { d: 'первый', w: 'https://e.com/1' },
      'evt-2': { d_ru: 'второй' },
    });
    // Файла нет / он битый — пустой кэш, без исключения.
    assert.deepEqual(loadCache(path.join(dir, 'nope.json.gz')), {});
    fs.writeFileSync(file, 'not gzip at all');
    assert.deepEqual(loadCache(file), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refresh: таблица закрыта — берём RPC list_active_events', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texts-rpc-'));
  const file = path.join(dir, 'event-texts.json.gz');
  const calls = [];
  const fetchImpl = async (query, init = {}) => {
    calls.push(`${init.method || 'GET'} ${query}`);
    if (query.includes('/rest/v1/events?')) {
      return { ok: false, status: 403, text: async () => 'permission denied' };
    }
    return {
      ok: true,
      json: async () => [
        { id: 'rpc-1', description_ru: 'текст из RPC', website: 'https://e.com/rpc' },
      ],
    };
  };
  try {
    const stats = await refresh({ url: 'https://db.test', key: 'k', file, fetchImpl });
    assert.equal(stats.source, 'list_active_events');
    assert.equal(stats.count, 1);
    assert.deepEqual(loadCache(file), {
      'rpc-1': { d_ru: 'текст из RPC', w: 'https://e.com/rpc' },
    });
    assert.ok(calls.some((c) => c.startsWith('POST') && c.includes('/rpc/list_active_events')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeCache: бюджет срезает длину и локали, но не записи', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texts-budget-'));
  const full = path.join(dir, 'full.json.gz');
  const tight = path.join(dir, 'tight.json.gz');
  try {
    const rows = Array.from({ length: 200 }, (_, i) => ({
      id: `id-${String(i).padStart(3, '0')}`,
      description_ru: 'Русское описание события для страницы. '.repeat(20),
      description_en: 'English description of the event for the page. '.repeat(20),
    }));
    const { cache } = mergeRows({}, rows);
    const wide = writeCache(cache, full);
    assert.equal(wide.secondary, true, 'с запасом бюджета вторая локаль сохраняется');
    const narrow = writeCache(cache, tight, { budget: 30 * 1024 });
    assert.equal(narrow.count, 200, 'ни одна запись не потеряна ради бюджета');
    assert.ok(narrow.gzip <= 30 * 1024, `gzip ${narrow.gzip}`);
    assert.equal(narrow.over, false);
    assert.ok(narrow.cap <= wide.cap);
    const back = loadCache(tight);
    assert.equal(Object.keys(back).length, 200);
    assert.ok(
      Object.values(back).every((e) => e.d_ru || e.d || e.d_en),
      'у каждой записи остался текст',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refresh: пагинация REST и запись кэша (без сети)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texts-refresh-'));
  const file = path.join(dir, 'event-texts.json.gz');
  const pages = [
    Array.from({ length: 1000 }, (_, i) => ({
      id: `id-${String(i).padStart(4, '0')}`,
      description_ru: `описание ${i}`,
      updated_at: '2026-12-03T00:00:00Z',
    })),
    [{ id: 'zzz', description_en: 'tail', website: 'https://e.com/z' }],
  ];
  const seen = [];
  const fetchImpl = async (query) => {
    seen.push(query);
    const index = Number(new URL(query).searchParams.get('offset')) / 1000;
    return { ok: true, json: async () => pages[index] ?? [] };
  };
  try {
    const stats = await refresh({ url: 'https://db.test/', key: 'k', file, fetchImpl });
    assert.equal(stats.rows, 1001);
    assert.equal(stats.count, 1001);
    assert.equal(seen.length, 2, 'вторая страница короче лимита — остановились');
    assert.match(seen[0], /select=id,description,description_ru,description_en,website,updated_at/);
    assert.match(seen[0], /order=id\.asc/);
    assert.equal(Object.keys(loadCache(file)).length, 1001);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/*  extendTexts (scripts/seo-prerender.mjs): полный текст из кэша      */
/* ------------------------------------------------------------------ */

// SEO_NO_RUN=1 — импорт модуля пре-рендера ради одной функции, без сборки
// страниц (модуль при импорте иначе зовёт main()).
process.env.SEO_NO_RUN = '1';
process.env.VITE_SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://example.invalid';
process.env.VITE_SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'test-anon-key';
const { extendTexts } = await import('./seo-prerender.mjs');

const LONG_600 = 'Полный текст события. '.repeat(27).slice(0, 600);
const SHORT_200 = 'Короткий текст события. '.repeat(10).slice(0, 200);

test('extendTexts: кэш удлиняет описание 200 → 600', () => {
  const cards = [{ id: 'evt-1', description_ru: SHORT_200, description_en: SHORT_200 }];
  const stats = { changed: 0 };
  extendTexts(cards, { 'evt-1': { d_ru: LONG_600, d_en: LONG_600 } }, stats);
  assert.equal(cards[0].description_ru, clampText(LONG_600));
  assert.equal(cards[0].description_en, clampText(LONG_600));
  assert.ok(cards[0].description_ru.length > 200 && cards[0].description_ru.length <= 600);
  assert.equal(stats.changed, 1);
});

test('extendTexts: короткий текст из кэша не укорачивает карточку', () => {
  const cards = [{ id: 'evt-1', description_ru: LONG_600 }];
  extendTexts(cards, { 'evt-1': { d_ru: SHORT_200 } });
  assert.equal(cards[0].description_ru, LONG_600);
});

test('extendTexts: нет id в кэше — карточка не меняется', () => {
  const cards = [{ id: 'evt-x', description_ru: SHORT_200 }];
  extendTexts(cards, { 'evt-1': { d_ru: LONG_600 } });
  assert.equal(cards[0].description_ru, SHORT_200);
});

test('extendTexts: RU-текст не попадает в description_en', () => {
  const cards = [{ id: 'evt-1', description_ru: '', description_en: '' }];
  extendTexts(cards, { 'evt-1': { d_ru: LONG_600 } });
  assert.equal(cards[0].description_ru, clampText(LONG_600), 'RU-поле берёт d_ru');
  assert.equal(cards[0].description_en, '', 'EN-поле без d_en остаётся пустым');
});

test('extendTexts: EN-поле берёт оригинал (d), если d_en нет', () => {
  const original = 'Original source text of the event. '.repeat(20).slice(0, 600);
  const cards = [{ id: 'evt-1', description_en: SHORT_200 }];
  extendTexts(cards, { 'evt-1': { d: original } });
  assert.equal(cards[0].description_en, clampText(original));
});

test('extendTexts: сущности источника снимаются, пустые поля заполняются', () => {
  const cards = [{ id: 'evt-1', description_ru: '' }];
  extendTexts(cards, { 'evt-1': { d_ru: 'Джаз &amp; блюз &#8212; вечер. '.repeat(15) } });
  assert.ok(cards[0].description_ru.startsWith('Джаз & блюз — вечер.'));
  assert.equal(cards[0].description_ru.length <= 600, true);
});
