/**
 * Разбор ссылок на фото: «исходный URL/путь → локальная копия».
 *
 * Одна и та же картинка приходит в разных видах:
 *   https://<ref>.supabase.co/storage/v1/object/public/photos/tg/x.jpg  (полный URL)
 *   photos/tg/x.jpg                                                    (путь от бакета)
 *   tg/x.jpg                                                           (путь внутри bucket `photos`)
 * Карта локальных копий (src/data/photo-map.json) пишется для тех же вариантов,
 * поэтому искать нужно по всем ключам, а не по точной строке: иначе фото из
 * активного фида (полный URL) не находило копию, собранную из плана (тот же
 * файл, но другой записи).
 *
 * ЗЕРКАЛО: src/lib/api.ts (photoKeys/photoUrl) — держать синхронно.
 */

/** Путь внутри Storage: «photos/tg/x.jpg» — после /object/public/. */
const STORAGE_KEY_RE = /\/storage\/v1\/object\/public\/(.+)$/i;

/** Все варианты ключа для одной ссылки на фото. */
export function photoKeys(src) {
  const s = String(src ?? '').trim();
  if (!s) return [];
  const keys = new Set([s]);
  const m = STORAGE_KEY_RE.exec(s);
  if (m) {
    const rel = m[1].replace(/^\/+/, '');
    keys.add(rel); // photos/tg/x.jpg
    keys.add(rel.replace(/^photos\//i, '')); // tg/x.jpg
  } else if (!/^(https?:|blob:|data:)/i.test(s)) {
    const rel = s.replace(/^\/+/, '');
    keys.add(rel);
    keys.add(`photos/${rel}`);
    keys.add(rel.replace(/^photos\//i, ''));
  }
  return [...keys];
}

/** Локальная копия фото по карте или '' (нет копии). */
export function lookupLocalPhoto(map, src) {
  if (!map) return '';
  for (const k of photoKeys(src)) {
    const hit = map[k];
    if (typeof hit === 'string' && hit) return hit;
  }
  return '';
}

/** Абсолютный URL фото в Storage (для скачивания). Относительный путь
 *  достраивается префиксом бакета `photos`. */
export function absolutePhotoUrl(src, supabaseUrl) {
  const s = String(src ?? '').trim();
  if (!s) return '';
  if (/^https?:/i.test(s)) return s;
  const base = String(supabaseUrl || '').replace(/\/+$/, '');
  if (!base) return '';
  return `${base}/storage/v1/object/public/photos/${s.replace(/^\/+/, '')}`;
}
