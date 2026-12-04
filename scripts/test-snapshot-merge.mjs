/**
 * Юнит правила «не понижать» (ТЗ, критерий приёмки 4).
 *
 * Три кейса: новый источник не отдал photos / description / website, а в
 * прод-снимке по тому же id они есть. Артефакт обязан унести прод-значение, а
 * meta.degraded — отразить реальность (false, если потерь нет).
 *
 * Запуск: node --test scripts/test-snapshot-merge.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DESCRIPTION_MAX,
  mergeNoDowngrade,
  normalizeFullCard,
  snapshotMeta,
} from './lib/snapshot-merge.mjs';

/** Ассемблер снапшота — тот же порядок, что в build-events-snapshot.mjs. */
function assemble(sourceRows, refRows, { mode = 'live', descMax = DESCRIPTION_MAX } = {}) {
  const refById = new Map();
  for (const row of refRows) {
    const card = normalizeFullCard(row, { descMax });
    if (card) refById.set(card.id, card);
  }
  const cards = [];
  for (const row of sourceRows) {
    const card = normalizeFullCard(row, { descMax });
    if (!card) continue;
    const ref = refById.get(card.id);
    cards.push(ref ? mergeNoDowngrade(card, ref, { descMax }) : card);
  }
  return { cards, meta: snapshotMeta(cards, { mode, referenceCards: [...refById.values()], descMax }) };
}

const PROD_CARD = {
  id: 'evt-1',
  title_ru: 'Событие',
  start_date: '2026-12-10',
  description_ru: 'Оригинальное описание события из базы. '.repeat(20),
  photos: ['photos/evt-1.jpg'],
  website: 'https://example.com/evt-1',
};

test('новый источник без photos: в артефакт уходит прод-значение', () => {
  const { cards, meta } = assemble(
    [{ id: 'evt-1', title_ru: 'Событие', start_date: '2026-12-10' }],
    [PROD_CARD],
  );
  assert.deepEqual(cards[0].photos, ['photos/evt-1.jpg']);
  assert.equal(cards[0].description_ru, PROD_CARD.description_ru.trim().slice(0, DESCRIPTION_MAX));
  assert.equal(cards[0].website, 'https://example.com/evt-1');
  assert.equal(meta.degraded, false);
  assert.deepEqual(meta.missing, []);
});

test('новый источник без description: описание берётся из прод-снимка', () => {
  const { cards, meta } = assemble(
    [{ id: 'evt-1', title_ru: 'Событие', start_date: '2026-12-10', photos: ['photos/evt-1.jpg'] }],
    [PROD_CARD],
  );
  assert.ok(cards[0].description_ru.length >= 200);
  assert.equal(meta.missing.includes('description'), false);
  assert.equal(meta.degraded, false);
});

test('новый источник без website: сайт берётся из прод-снимка', () => {
  const { cards, meta } = assemble(
    [{ id: 'evt-1', title_ru: 'Событие', start_date: '2026-12-10', description_ru: 'Текст '.repeat(60) }],
    [PROD_CARD],
  );
  assert.equal(cards[0].website, 'https://example.com/evt-1');
  assert.equal(meta.missing.includes('website'), false);
});

test('потерь нет только когда данные есть: без донора meta.degraded=true и missing честный', () => {
  const empty = { id: 'evt-1', title_ru: 'Событие', start_date: '2026-12-10' };
  const { cards, meta } = assemble([empty], [empty]);
  assert.deepEqual(cards[0].photos, undefined);
  assert.equal(meta.degraded, true);
  assert.deepEqual(meta.missing, ['photos', 'description', 'website']);
});

test('аварийный режим (mode=prod) помечается degraded даже с полными данными', () => {
  const { meta } = assemble([PROD_CARD], [PROD_CARD], { mode: 'prod' });
  assert.equal(meta.degraded, true);
  assert.deepEqual(meta.missing, []);
});

test('описание в снапшоте не длиннее потолка', () => {
  const long = { ...PROD_CARD, description_ru: 'я'.repeat(3000) };
  const { cards } = assemble([long], []);
  assert.equal(cards[0].description_ru.length, DESCRIPTION_MAX);
});

test('title сохраняется: без него пре-рендер пропускает карточку целиком', () => {
  const card = normalizeFullCard({
    id: 'evt-1',
    title: 'Оригинальный заголовок',
    title_ru: 'Перевод',
    start_date: '2026-12-10',
  });
  assert.equal(card.title, 'Оригинальный заголовок');
  assert.equal(card.title_ru, 'Перевод');
});

test('meta: доноры с чужими id не объявляют потерю полей', () => {
  // План фото и кэш текстов держат тысячи событий, которых нет в активном
  // наборе. Их покрытие нельзя считать «потерей»: иначе живая сборка с полным
  // набором описаний объявлялась degraded (поймано 04.12.2026, когда план фото
  // вырос до 1166 записей).
  const own = normalizeFullCard({
    id: 'evt-1',
    title_ru: 'Событие',
    description_ru: 'Описание события. '.repeat(20),
    photos: ['photos/evt-1.jpg'],
    website: 'https://example.com/evt-1',
  });
  const foreign = normalizeFullCard({
    id: 'evt-other',
    description_ru: 'Чужое описание. '.repeat(20),
    photos: ['photos/evt-other.jpg'],
    website: 'https://example.com/other',
  });
  const meta = snapshotMeta([own], { mode: 'live', referenceCards: [own, foreign] });
  assert.equal(meta.degraded, false);
  assert.deepEqual(meta.missing, []);
});
