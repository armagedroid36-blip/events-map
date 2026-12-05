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

/** Заглушка сайта-источника вместо фото события (og-default.png, placeholder…).
 *  Такая картинка живая (200) и потому проходит пробу «мёртвый URL», но это НЕ
 *  фото: cyprus.bz/og-default.png весит 295 КБ и уезжал на страницу события
 *  (замер 1212: карточка 3f3976ff). Пробу «битая ссылка» это не заменяет. */
const PLACEHOLDER_PHOTO_RE =
  /(?:^|[\s\/_.-])(?:og-default|placeholder|no-image|noimage|default|dummy|blank|stub|logo|sprite|coming[-_]?soon)(?:[\s\/_.-]|$)/i;

export function isPlaceholderPhoto(u) {
  const s = String(u ?? '').trim();
  if (!s) return false;
  let path = s;
  try {
    path = new URL(s).pathname;
  } catch {
    /* относительный путь — проверяем как есть */
  }
  return PLACEHOLDER_PHOTO_RE.test(path) || PLACEHOLDER_PHOTO_RE.test(s.split('?')[0]);
}

/** Список фото для записи в базу: только безопасные URL без заглушек источника.
 *  Снимок витрины фильтрует заглушки сам (usablePhoto), но корень — здесь: если
 *  сборщик кладёт og-default.png/coming_soon в photos, заглушка живёт в базе и
 *  возвращается в каждый снимок, пока её не срежут (замер 1264: 61 карточка). */
export function cleanPhotoList(list) {
  const arr = Array.isArray(list) ? list : [list];
  return arr.map((u) => safePhotoUrl(u)).filter(Boolean);
}

/** Безопасный абсолютный http(s)-URL или '' (js:, data:, кавычки, пробелы — отказ;
 *  заглушка сайта-источника — тоже отказ, это не фото события). */
export function safePhotoUrl(u) {
  const s = String(u ?? '').trim();
  if (!s || /[\s"'<>]/.test(s)) return '';
  if (isPlaceholderPhoto(s)) return '';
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
 * URL отдаёт картинку через сервис ресайза (?w=/?h=/?fit= и т.п.) — размер,
 * снятый пробой, может не совпасть с тем, что получит браузер.
 * @param {string} src безопасный абсолютный URL
 */
export function resizeSizedUrl(src) {
  const q = String(src || '').split('?')[1] || '';
  if (!q) return false;
  return /(^|&)(w|h|width|height|fit|crop|resize|size)=/i.test(q);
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
  // Атрибуты размеров только у «честных» URL: у сервисов ресайза (?w=&h= в
  // cyprus.bz и подобных) сервер отдаёт РАЗНЫЕ файлы разным клиентам, и размер,
  // снятый пробой сборки, не совпадает с тем, что получит браузер
  // (замер 1207: атрибут 516x332 при фактических 516x177) — резервировать
  // неверную рамку хуже, чем не резервировать вовсе.
  const dims = resizeSizedUrl(src) ? '' : sizeAttrs(PHOTO_SIZES.get(src));
  return (
    '  <figure class="event-photo">' +
    `<img src="${escAttr(src)}"${dims} alt="${escAttr(alt)}" loading="lazy" decoding="async">` +
    '</figure>'
  );
}
