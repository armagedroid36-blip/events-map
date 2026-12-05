/**
 * Правила полного снапшота для пре-рендера (public/data/events-full.json).
 *
 * Зачем отдельный модуль: правило «не понижать» (описание/фото/сайт события не
 * теряются, если новый источник их не отдал) — единственное место, где данные
 * могут молча обеднеть. Логика вынесена из сборщика, чтобы её покрывал юнит
 * (scripts/test-snapshot-merge.mjs), а не проверка «на глаз» по проду.
 */
import { isPlaceholderPhoto } from '../event-photo.mjs';

/** Потолок описания в снимке (ТЗ: ≤ 600 знаков). */
export const DESCRIPTION_MAX = 600;
/** Ниже этого описание не режем даже под бюджет gzip: абзацу на странице нужно ≥200. */
export const DESCRIPTION_MIN = 200;
/** Бюджет gzip одного файла данных (ТЗ: ≤ 400 КБ). */
export const FULL_GZIP_BUDGET = 400 * 1024;

/** Поля, которые запрещено терять (ТЗ «не понижать»). */
export const PROTECTED_FIELDS = ['photos', 'description', 'website'];

/** Фото карточки, пригодное к публикации: непустая строка и не заглушка
 *  сайта-источника. Правило одно на сборщик и пререндер (event-photo.mjs):
 *  cyprus.bz/og-default.png (52 карточки) и Rialto coming_soon (7) жили в
 *  снимке как «фото события» и раздували метрику with_photos (замер 1264). */
function usablePhoto(p) {
  return hasText(p) && !isPlaceholderPhoto(p);
}

/** Текстовые поля карточки — как в RPC list_active_events и src/lib/types.ts.
 *  `title` обязателен: пре-рендер пропускает карточку без строкового title
 *  (заголовок-оригинал, когда перевода нет), и без него из снимка выходило
 *  0 активных страниц — поймано на первом же прогоне CI (02.12.2026). */
const TEXT_FIELDS = [
  'title',
  'title_ru',
  'title_en',
  'website',
  'city',
  'country',
  'address',
  'source_lang',
  'slug_ru',
  'slug_en',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'currency',
  'category_id',
  'owner_id',
  'org_display_name',
  'org_avatar_url',
  'updated_at',
  'created_at',
  'status',
  'language',
];

const NUMBER_FIELDS = ['lat', 'lng', 'price'];

export function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function hasPhotos(value) {
  return Array.isArray(value) && value.some((p) => hasText(p));
}

/** Однострочный текст не длиннее cap: переводы строк и двойные пробелы в
 *  снимке не нужны, а на 1900 карточках они стоят десятки килобайт. */
export function cleanText(value, cap = DESCRIPTION_MAX) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, cap) : '';
}

/**
 * Карточка снимка: только поля из ТЗ, описания ужаты до cap, фото — одно.
 * Пустые значения не пишем вовсе (payload, а не «null на каждое поле»).
 */
export function normalizeFullCard(row, { descMax = DESCRIPTION_MAX } = {}) {
  if (!row || typeof row.id !== 'string' || !row.id) return null;
  const card = { id: row.id };
  for (const key of TEXT_FIELDS) {
    const value = row[key];
    if (value === null || value === undefined) continue;
    const text = typeof value === 'string' ? value.trim() : String(value);
    if (text) card[key] = text;
  }
  for (const key of ['description', 'description_ru', 'description_en']) {
    const text = cleanText(row[key], descMax);
    if (text) card[key] = text;
  }
  const photos = Array.isArray(row.photos)
    ? row.photos.filter(usablePhoto).slice(0, 1)
    : hasText(row.photos) && usablePhoto(row.photos)
      ? [row.photos]
      : [];
  if (photos.length) card.photos = photos;
  for (const key of NUMBER_FIELDS) {
    const value = row[key];
    if (value === null || value === undefined || value === '') continue;
    const num = Number(value);
    if (Number.isFinite(num)) card[key] = num;
  }
  if (typeof row.donation === 'boolean') card.donation = row.donation;
  if (typeof row.is_international === 'boolean') card.is_international = row.is_international;
  if (typeof row.sold_out === 'boolean') card.sold_out = row.sold_out;
  if (Array.isArray(row.languages)) {
    const langs = row.languages.filter((l) => hasText(l)).slice(0, 4);
    if (langs.length) card.languages = langs;
  }
  if (row.recurrence && typeof row.recurrence === 'object') card.recurrence = row.recurrence;
  return card;
}

/**
 * «Не понижать»: если в новой карточке нет описания (любого из трёх полей),
 * фото или сайта, а в эталоне (прод-снимок / прошлая сборка, тот же id) они
 * есть — берём эталонное значение. Остальные поля остаются свежими.
 */
export function mergeNoDowngrade(card, reference, { descMax = DESCRIPTION_MAX } = {}) {
  if (!card || !reference) return card;
  const out = { ...card };
  for (const key of ['description', 'description_ru', 'description_en']) {
    if (!hasText(out[key]) && hasText(reference[key])) {
      out[key] = cleanText(reference[key], descMax);
      if (!out[key]) delete out[key];
    }
  }
  if (!hasPhotos(out.photos) && hasPhotos(reference.photos)) {
    const refPhotos = reference.photos.filter(usablePhoto).slice(0, 1);
    if (refPhotos.length) out.photos = refPhotos;
  }
  if (!hasText(out.website) && hasText(reference.website)) out.website = reference.website;
  return out;
}

function coverage(cards) {
  return {
    description: cards.filter(
      (c) => hasText(c.description_ru) || hasText(c.description_en) || hasText(c.description),
    ).length,
    photos: cards.filter((c) => hasPhotos(c.photos)).length,
    website: cards.filter((c) => hasText(c.website)).length,
  };
}

/**
 * meta снапшота. degraded — не «мало фото у карточек вообще» (у части событий
 * фото нет в данных), а «сборка потеряла то, что было у эталона, или взята не
 * из живой базы». missing — поля, которых в артефакте нет вовсе либо по
 * которым при слиянии потеряно хоть одно значение по id.
 */
export function snapshotMeta(cards, { mode, referenceCards = [], descMax = DESCRIPTION_MAX } = {}) {
  const now = coverage(cards);
  const refById = new Map();
  for (const item of referenceCards) {
    if (item && typeof item.id === 'string') refById.set(item.id, item);
  }
  // Покрытие эталона считаем ТОЛЬКО по id, которые есть в снимке: доноры
  // (план фото, кэш текстов) держат тысячи событий, которых в активном наборе
  // нет, и их покрытие нельзя мерить как «потерю» — иначе живая сборка с
  // 120/120 фото объявлялась degraded только потому, что в плане 1166 записей.
  const present = new Set(cards.map((c) => c.id));
  const ref = coverage(referenceCards.filter((c) => c && present.has(c.id)));
  const missing = [];
  for (const field of PROTECTED_FIELDS) {
    const lost = cards.filter((card) => {
      const source = refById.get(card.id);
      if (!source) return false;
      const had = field === 'photos' ? hasPhotos(source.photos) : hasText(source[field]);
      if (!had) return false;
      const kept =
        field === 'photos'
          ? hasPhotos(card.photos)
          : field === 'description'
            ? hasText(card.description) || hasText(card.description_ru) || hasText(card.description_en)
            : hasText(card[field]);
      return !kept;
    }).length;
    if (now[field] === 0 || lost > 0 || (ref[field] > 0 && now[field] < ref[field] * 0.95)) {
      missing.push(field);
    }
  }
  return {
    degraded: missing.length > 0 || mode !== 'live',
    missing,
    mode,
    count: cards.length,
    with_description: now.description,
    with_photos: now.photos,
    with_website: now.website,
    description_limit: descMax,
  };
}
