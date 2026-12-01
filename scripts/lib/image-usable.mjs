// Проверка «картинка источника реально отдаётся» перед записью в карточку.
// Причина: у Балифорума в media/desktopPreview встречаются previewUrl на ОБЪЕКТ,
// которого в их Storage нет (Ceph отдаёт 403 AccessDenied) — карточка на проде
// показывает битую картинку (класс измерен запуском 1201: 1 из 134 фото).
// Кэш на прогон: один и тот же URL у серии событий проверяется один раз.
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

const MIN_BYTES = 1000; // заглушки/ошибки меньше килобайта — не фото

async function request(url, method, headers) {
  const res = await fetch(url, {
    method,
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(9000),
  });
  return res;
}

export async function imageUsable(url, cache = new Map()) {
  if (!url || typeof url !== 'string') return false;
  if (cache.has(url)) return cache.get(url);
  let ok = false;
  try {
    let res = await request(url, 'HEAD', { 'User-Agent': UA, Accept: 'image/*,*/*;q=0.8' });
    // Часть CDN не любит HEAD — добираем первыми байтами.
    if (!res.ok || res.status === 405 || res.status === 403) {
      res = await request(url, 'GET', {
        'User-Agent': UA,
        Accept: 'image/*,*/*;q=0.8',
        Range: 'bytes=0-2047',
      });
    }
    if (res.ok) {
      const len = Number(res.headers.get('content-length') || 0);
      ok = len === 0 ? res.status === 200 : len >= MIN_BYTES;
      if (!len) {
        const buf = await res.arrayBuffer().catch(() => null);
        ok = !!buf && buf.byteLength >= MIN_BYTES;
      }
    }
  } catch {
    ok = false;
  }
  cache.set(url, ok);
  return ok;
}

// Оставляет только реально отдающиеся картинки, порядок сохраняется.
export async function usableImages(urls, { limit = 3, cache = new Map() } = {}) {
  const out = [];
  for (const u of urls) {
    if (out.length >= limit) break;
    if (await imageUsable(u, cache)) out.push(u);
  }
  return out;
}
