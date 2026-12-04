/**
 * Фаза 2: перенос собственных фото событий из Supabase Storage в статику сайта.
 *
 * Было: каждое открытие карточки/страницы события тянуло файл из бакета
 * `photos` проекта Supabase — это и был основной egress (152 МБ × просмотры,
 * квота 5 ГБ выжигалась краулерами). Стало: одно фото на событие лежит рядом
 * с сайтом на GitHub Pages — public/data/photos/<event-slug>/cover-800.webp,
 * сжатое до ширины 800 px в webp q80.
 *
 * Источники списка (оба, дедуп по URL):
 *   1) scripts/data/photo-plan.json — снимок «событие → URL фото» из резервной
 *      копии базы (архивные и старые карточки);
 *   2) public/data/events.json — активный фид (photos[0] из RPC
 *      list_active_event_cards, миграция 20261129b); его кладёт
 *      build-events-snapshot.mjs ПЕРЕД этим шагом.
 *
 * Скрипт идемпотентен: уже скачанные файлы пропускаются, повторный запуск
 * докачивает недостающие. Карта src/data/photo-map.json пишется ТОЛЬКО по
 * реально существующим файлам (раньше туда попадали и неудачные загрузки —
 * страница ссылалась на несуществующий data/photos/…/cover-800.webp).
 *
 * Запуск:
 *   node scripts/photos-local.mjs            # скачать и сжать недостающие
 *   node scripts/photos-local.mjs --dry      # только показать план
 *
 * Требуется ffmpeg в PATH (libwebp). Если Storage отвечает 402/квота —
 * пишем «База недоступна по квоте, пропуск» и выходим с кодом 0: сборка
 * деградирует (фото не будет, страницы останутся с логотипом), но не падает.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { isQuotaError, isQuotaText } from './lib/quota.mjs';
import { absolutePhotoUrl, photoKeys } from './lib/photo-path.mjs';

const ROOT = process.cwd();
const PLAN_FILE =
  process.env.PHOTO_PLAN_FILE || path.join(ROOT, 'scripts/data/photo-plan.json');
const EVENTS_FILE = path.join(ROOT, 'public/data/events.json');
const OUT_ROOT = path.join(ROOT, 'public/data/photos');
const MAP_FILE = path.join(ROOT, 'src/data/photo-map.json');
const DRY = process.argv.includes('--dry');
const WIDTH = 800;
const QUALITY = 80;
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';

/** Слаг события: из базы (slug_ru/slug_en), иначе транслит заголовка, иначе id */
function slugify(text) {
  const map = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
    й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
    у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y',
    ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  return String(text || '')
    .toLowerCase()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function uniqueSlug(item, used) {
  let base = item.slug_ru || item.slug_en || slugify(item.title) || 'event';
  let slug = base;
  if (used.has(slug)) slug = `${base}-${String(item.id || '').slice(0, 6)}`;
  used.add(slug);
  return slug;
}

/** Плоский список «что скачать»: план + активный фид, дедуп по URL. */
function loadPlan() {
  const items = [];
  const seen = new Set();
  const add = (raw) => {
    if (!raw || typeof raw !== 'object') return;
    const photo = String(raw.photo || '').trim();
    if (!photo) return;
    const abs = absolutePhotoUrl(photo, SUPABASE_URL);
    if (!abs) {
      console.warn(`[photos] нет URL бакета для «${photo}» — пропускаю`);
      return;
    }
    if (seen.has(abs)) return;
    seen.add(abs);
    items.push({ ...raw, photo: abs });
  };
  try {
    const plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'));
    for (const it of Array.isArray(plan) ? plan : plan.items || []) add(it);
    console.log(`[photos] план: ${items.length} фото (${path.relative(ROOT, PLAN_FILE)})`);
  } catch (err) {
    console.warn(`[photos] план не прочитан (${err.message}) — беру только активный фид`);
  }
  try {
    const snap = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8'));
    const cards = Array.isArray(snap) ? snap : snap.cards || [];
    let added = 0;
    for (const c of cards) {
      const first = Array.isArray(c.photos) ? c.photos[0] : '';
      if (!first) continue;
      const before = items.length;
      add({
        id: c.id,
        slug_ru: c.slug_ru,
        slug_en: c.slug_en,
        title: c.title_ru || c.title || c.title_en,
        photo: first,
      });
      if (items.length > before) added += 1;
    }
    console.log(`[photos] активный фид: +${added} фото (всего ${items.length})`);
  } catch {
    /* снимка нет — не ошибка: план остаётся */
  }
  return items;
}

/**
 * Хосты, которые режут полный GET (Range отдают, а тело — висит): cyprus.bz
 * после 402-инцидента отдавал 206 на пробу и таймаутил на полную загрузку.
 * Такие URL тянем через wsrv.nl — тот же кэш-CDN, что сайт уже использует для
 * Storage; проверено: 200 / 43 КБ webp за 0,5 с.
 */
const PROXY_HOSTS = new Set(['cyprus.bz', 'www.cyprus.bz']);
const DOWNLOAD_TIMEOUT_MS = 25_000;

function proxied(url) {
  return `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=800&output=webp&q=78`;
}

async function fetchPhoto(target) {
  const res = await fetch(target, {
    headers: { 'User-Agent': 'events-map-photos-local/1.0' },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status} ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

async function download(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    /* не absolute URL — пробуем как есть */
  }
  const targets = PROXY_HOSTS.has(host) ? [proxied(url)] : [url, proxied(url)];
  let lastErr;
  for (const target of targets) {
    try {
      const buf = await fetchPhoto(target);
      // wsrv отдаёт уже готовый webp шириной 800 — перекодировать его ffmpeg'ом
      // незачем: на раннере это половина всего CPU сборки.
      const ready = target !== url && buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF';
      return { buf, ready };
    } catch (err) {
      lastErr = err;
      // 402 — закрыт Storage: проксировать бессмысленно, отдаём ошибку сразу
      if (err.status === 402) break;
    }
  }
  throw lastErr;
}

function toWebp(buf, outFile) {
  const tmp = path.join(path.dirname(outFile), '.download.tmp');
  fs.writeFileSync(tmp, buf);
  try {
    execFileSync(
      'ffmpeg',
      [
        '-y', '-loglevel', 'error',
        '-i', tmp,
        // не апскейлим: ширина 800 — верхняя граница
        '-vf', `scale='min(${WIDTH},iw)':-2`,
        '-c:v', 'libwebp',
        '-quality', String(QUALITY),
        '-preset', 'photo',
        '-an',
        outFile,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const plan = loadPlan();
const used = new Set();
fs.mkdirSync(OUT_ROOT, { recursive: true });
const map = {};
let done = 0;
let skipped = 0;
let failed = 0;

/** Записать в карту все варианты ключа (URL, photos/…, …) для готового файла. */
function mapKeys(photo, rel) {
  for (const k of photoKeys(photo)) map[k] = rel;
}

const tasks = [];
for (const item of plan) {
  const slug = uniqueSlug(item, used);
  const dir = path.join(OUT_ROOT, slug);
  const outFile = path.join(dir, 'cover-800.webp');
  const rel = `data/photos/${slug}/cover-800.webp`;

  if (fs.existsSync(outFile)) {
    mapKeys(item.photo, rel);
    skipped += 1;
    continue;
  }
  if (DRY) {
    console.log(`[photos] план: ${item.photo} → ${rel}`);
    continue;
  }
  tasks.push({ item, dir, outFile, rel });
}

// Скачивание параллельное: после засева плана фото (~1800 записей) на чистом
// раннере последовательный цикл не укладывался в таймаут джоба (40 мин).
// Пул ограничен: ffmpeg на 2-ядерном раннере при большей параллельности
// начинает конкурировать за CPU и суммарное время только растёт.
const CONCURRENCY = Math.max(1, Number(process.env.PHOTOS_CONCURRENCY || 6));
// Без ffmpeg локальную копию JPEG/PNG не сделать. Проверяем один раз: иначе
// раннер без ffmpeg скачивает сотни картинок впустую (04.12.2026: 726 ошибок
// spawnSync ENOENT после полной загрузки каждой).
const HAS_FFMPEG = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!HAS_FFMPEG) {
  console.log('[photos] ffmpeg не найден — локальные копии не делаю (кроме готовых webp из wsrv), страницы возьмут исходные URL');
}
if (tasks.length) {
  let next = 0;
  let quota = 0;
  let stopping = false;
  const worker = async () => {
    while (next < tasks.length && !stopping) {
      const t = tasks[next];
      next += 1;
      try {
        let itemHost = '';
        try {
          itemHost = new URL(t.item.photo).hostname.toLowerCase();
        } catch {
          /* относительный путь — как есть */
        }
        if (!HAS_FFMPEG && !PROXY_HOSTS.has(itemHost)) {
          failed += 1;
          continue;
        }
        const { buf, ready } = await download(t.item.photo);
        fs.mkdirSync(t.dir, { recursive: true });
        if (ready) fs.writeFileSync(t.outFile, buf);
        else toWebp(buf, t.outFile);
        mapKeys(t.item.photo, t.rel);
        done += 1;
        if (done % 25 === 0) console.log(`[photos] ${done} готово…`);
      } catch (err) {
        failed += 1;
        if (isQuotaError(err) || isQuotaText(String(err.message))) {
          quota += 1;
          // Раньше первый же 402 делал quotaSkip() — то есть прогон выходил
          // ДО записи карты, и уже скачанные фото пропадали. Теперь 402 на
          // отдельной ссылке (план смешивает внешние хосты и Storage) просто
          // выкидывает её; останавливаемся, только если закрыт весь бакет.
          if (quota >= 25) {
            stopping = true;
            console.log('[photos] 402 на 25 фото — Storage закрыт по квоте, остаток пропускаю');
            return;
          }
        } else if (failed <= 10) {
          console.warn(`[photos] не взято ${t.item.photo}: ${err.message}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
  if (quota) console.log(`[photos] пропущено по 402: ${quota}`);
}

if (!DRY) {
  fs.mkdirSync(path.dirname(MAP_FILE), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(MAP_FILE, `${JSON.stringify(sorted, null, 0)}\n`);
  const bytes = fs
    .readdirSync(OUT_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .reduce((sum, d) => {
      const f = path.join(OUT_ROOT, d.name, 'cover-800.webp');
      return sum + (fs.existsSync(f) ? fs.statSync(f).size : 0);
    }, 0);
  console.log(
    `[photos] скачано ${done}, уже было ${skipped}, ошибок ${failed}; ` +
      `всего на диске ${(bytes / 1024 / 1024).toFixed(1)} МБ, карта ${Object.keys(map).length} записей`,
  );
}
