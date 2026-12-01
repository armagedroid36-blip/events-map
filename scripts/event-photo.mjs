/**
 * Видимое фото события на статической странице (/event/<uuid>/<slug>/).
 *
 * Зачем: пререндер до этого отдавал фото ТОЛЬКО в og:image/JSON-LD — на самой
 * странице тегов <img> не было вовсе (замер 1147: 0 img на 60 страницах, при
 * этом у 16/60 есть живое фото в og:image). Посетитель и поисковик картинку не
 * видели.
 *
 * Правила:
 * - в разметку идёт только безопасный абсолютный http(s)-URL (без пробелов,
 *   кавычек и угловых скобок) — так же, как sanitizeWebsite в source-link.mjs;
 * - логотип сайта (фолбэк «фото нет») НЕ рендерим: это не фото события;
 * - alt = название события (обязателен, иначе блок не выводится);
 * - loading="lazy" + decoding="async": фото не тормозит первую отрисовку;
 * - width/height печатаются, когда размер снят пробой сборки (setPhotoSize),
 *   чтобы браузер резервировал место и вёрстка не сдвигалась (CLS, замер 1201).
 *
 * Функция без побочных эффектов и зависимостей: seo-prerender.mjs при импорте
 * зовёт main(), поэтому проверяемая логика живёт в этом модуле.
 */
import { sizeAttrs } from './lib/image-size.mjs';

/** Безопасный абсолютный http(s)-URL или '' (js:, data:, кавычки, пробелы — отказ). */
export function safePhotoUrl(u) {
  const s = String(u ?? '').trim();
  if (!s || /[\s"'<>]/.test(s)) return '';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
  return parsed.href;
}

/** Экранирование текста/атрибута для HTML. */
export function escAttr(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Размеры фото по URL — заполняет сборка (seo-prerender: probeImage), читает
 * eventPhotoHtml. Ключ — нормализованный safePhotoUrl.
 */
const PHOTO_SIZES = new Map();

/** Запомнить размер картинки (width/height в пикселях). Мусор игнорируется. */
export function setPhotoSize(url, width, height) {
  const key = safePhotoUrl(url);
  const w = Number(width);
  const h = Number(height);
  if (!key || !(w >= 1) || !(h >= 1)) return;
  PHOTO_SIZES.set(key, { width: Math.round(w), height: Math.round(h) });
}

/** Текущее число известных размеров (для лога сборки). */
export function photoSizeCount() {
  return PHOTO_SIZES.size;
}

/** Размер картинки по URL или null. */
export function photoSizeOf(url) {
  const key = safePhotoUrl(url);
  return key ? PHOTO_SIZES.get(key) || null : null;
}

/**
 * HTML-блок фото события: одна строка `<figure>` с `<img>`, либо '' когда
 * фото нет, URL небезопасен или это логотип-фолбэк.
 *
 * @param {string} name     название события (для alt)
 * @param {string} photoUrl абсолютный URL фото (как пришёл из eventImage)
 * @param {string} logoUrl  URL логотипа сайта — фолбэк, не рендерится
 */
export function eventPhotoHtml(name, photoUrl, logoUrl = '') {
  const alt = String(name ?? '').replace(/\s+/g, ' ').trim();
  const src = safePhotoUrl(photoUrl);
  if (!alt || !src) return '';
  const logo = safePhotoUrl(logoUrl);
  if (logo && src === logo) return '';
  const dims = sizeAttrs(PHOTO_SIZES.get(src));
  return (
    '  <figure class="event-photo">' +
    `<img src="${escAttr(src)}"${dims} alt="${escAttr(alt)}" loading="lazy" decoding="async">` +
    '</figure>'
  );
}
