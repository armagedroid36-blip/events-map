// Разбор картинки поста t.me из HTML embed-страницы (?embed=1&mode=tme).
// Чистая функция — используется tg-photo-backfill.mjs и юнитом dot-tg-embed-image-check.mjs.
// Приоритет: обложка (background-image) — настоящее фото поста; og:image — запас.
// Чужие/иконочные URL (telegram.org, аватары) отбрасываются: берём только CDN файлов.
export function imageFromEmbed(html) {
  const s = String(html || '');
  const bg = [...s.matchAll(/background-image:\s*url\(['"]?([^'")]+)['"]?\)/g)].map((m) => m[1]);
  const og = [...s.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/g)].map((m) => m[1]);
  const pick = (u) => (u.startsWith('//') ? `https:${u}` : u);
  const usable = [...bg, ...og].map(pick).filter((u) => /telesco\.pe|telegram-cdn/.test(u));
  return usable[0] || null;
}
