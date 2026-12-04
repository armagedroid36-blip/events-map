/**
 * Разовая засевка durable-кэша из локального дампа базы.
 *
 * Зачем: Supabase закрыт по квоте (402 exceed_egress_quota) с 26.11.2026, а в
 * CI дампов базы нет — кэш текстов (scripts/data/event-texts.json.gz) и план
 * фото (scripts/data/photo-plan.json) нечем наполнить. Здесь оба файла берутся
 * из последнего локального дампа владельца (C:\Users\armag\backups\events-map).
 *
 * Засев делается ОДИН раз и коммитится; дальше кэш пополняет обычный шаг
 * сборки «Кэш текстов событий» при живой базе.
 *
 * Что пишем:
 *  1) event-texts.json.gz — активные события с непустым описанием;
 *  2) photo-plan.json — активные события с фото; из каждой группы фото
 *     выбирается ЖИВОЙ URL (проба 2xx + image/*): Storage под 402 не годится,
 *     внешние источники (cyprus.bz и т.п.) живут. Это файл-донор, а не поле
 *     карточки (решение ТЗ), его читает build-events-snapshot.mjs.
 *
 * Запуск:
 *   node scripts/seed-event-texts-from-dump.mjs
 *   node scripts/seed-event-texts-from-dump.mjs --dump C:/path/to/dump.json.gz
 *   node scripts/seed-event-texts-from-dump.mjs --no-probe   # без проверки URL
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import process from 'node:process';
import { mergeRows, writeCache, TEXT_CACHE_BUDGET } from './event-texts-cache.mjs';

const DUMP_DIR = process.env.EVENTS_DUMP_DIR || 'C:/Users/armag/backups/events-map';
const PLAN_FILE = path.resolve(process.env.PHOTO_PLAN_FILE || 'scripts/data/photo-plan.json');
const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const NO_PROBE = args.includes('--no-probe');

function latestDump() {
  const files = fs
    .readdirSync(DUMP_DIR)
    .filter((f) => /^events-map-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f))
    .sort();
  if (!files.length) throw new Error(`в ${DUMP_DIR} нет дампов events-map-YYYY-MM-DD.json.gz`);
  return path.join(DUMP_DIR, files.at(-1));
}

function readDump(file) {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  const events = Array.isArray(raw) ? raw : raw?.events;
  if (!Array.isArray(events) || events.length < 50) {
    throw new Error(`дамп ${file}: ожидался массив events, получено ${events?.length ?? 'ничего'}`);
  }
  return events;
}

const isStorageUrl = (u) => /supabase\.co\/storage/i.test(String(u || ''));
const hasHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim());
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;

/** Проба картинки теми же правилами, что в пре-рендере (scripts/seo-prerender.mjs):
 *  2xx + Content-Type image/* (или binary/octet-stream); 206 допустим. */
async function probeImage(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { Range: 'bytes=0-1023', Accept: 'image/*,*/*;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    const ok = res.status >= 200 && res.status < 300 && (type.startsWith('image/') || type.startsWith('binary/octet-stream'));
    try {
      await res.body?.cancel();
    } catch {
      /* поток уже закрыт */
    }
    return { ok, status: res.status, type };
  } catch (err) {
    return { ok: false, status: 0, type: '', error: err?.name || String(err) };
  }
}

/** Кандидаты по убыванию надёжности: сначала внешние (живут), потом Storage (402). */
function photoCandidates(ev) {
  const list = (Array.isArray(ev.photos) ? ev.photos : []).filter(hasHttp).map((u) => u.trim());
  return [...list.filter((u) => !isStorageUrl(u)), ...list.filter(isStorageUrl)];
}

async function pickLivePhoto(ev) {
  const candidates = photoCandidates(ev).slice(0, 3);
  if (!candidates.length) return '';
  if (NO_PROBE) return candidates[0];
  for (const url of candidates) {
    const r = await probeImage(url);
    if (r.ok) return url;
  }
  return '';
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const dump = argValue('--dump') || latestDump();
console.log(`[seed] дамп: ${dump}`);
const events = readDump(dump);
const active = events.filter((e) => e && e.status === 'active');

// --- 1. Кэш текстов -------------------------------------------------------
const withText = active.filter((e) =>
  [e.description, e.description_ru, e.description_en].some(hasText),
);
const merged = mergeRows({}, withText);
const written = writeCache(merged.cache);
console.log(
  `[seed] кэш текстов: ${written.count} записей, gzip ${(written.gzip / 1024).toFixed(0)} КБ ` +
    `(бюджет ${(TEXT_CACHE_BUDGET / 1024).toFixed(0)} КБ), cap ${written.cap}` +
    `${written.secondary ? ', обе локализации' : ', одна локализация'}` +
    `${written.over ? ' — БЮДЖЕТ ПРЕВЫШЕН' : ''}`,
);
if (written.count < 1400) console.warn(`[seed] ВНИМАНИЕ: записей ${written.count} < 1400`);

// --- 2. План фото ---------------------------------------------------------
// План собираем НЕ из старого файла, а заново по активным событиям дампа:
// старые записи ссылались на Supabase Storage закрытого проекта (402), и
// photos-local на первой же такой ссылке делал quotaSkip() — то есть не
// скачивал вообще ничего. В плане остаются только URL, прошедшие пробу
// 2xx + image/*; мёртвые выкидываются, поэтому в разметку не попадут.
const withPhotos = active.filter((e) => photoCandidates(e).length);
console.log(`[seed] событий с фото: ${withPhotos.length}, проверяю живые URL${NO_PROBE ? ' (проба отключена)' : ''}…`);
let done = 0;
const picked = await mapLimit(withPhotos, 16, async (ev) => {
  const photo = await pickLivePhoto(ev);
  done += 1;
  if (done % 200 === 0) console.log(`[seed] … ${done}/${withPhotos.length}`);
  return { ev, photo };
});

const oldPlan = (() => {
  try {
    const parsed = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : parsed?.events ?? [];
  } catch {
    return [];
  }
})();
const previous = new Map(oldPlan.filter((x) => x?.id).map((x) => [x.id, x.photo]));
const plan = [];
let kept = 0;
let changed = 0;
let noLive = 0;
for (const { ev, photo } of picked) {
  if (!photo) {
    noLive += 1;
    continue;
  }
  if (previous.get(ev.id) === photo) kept += 1;
  else changed += 1;
  plan.push({
    id: ev.id,
    slug_ru: ev.slug_ru || undefined,
    slug_en: ev.slug_en || undefined,
    title: ev.title || undefined,
    photo,
    n: Array.isArray(ev.photos) ? ev.photos.length : 1,
  });
}
const dropped = oldPlan.length - [...previous.keys()].filter((id) => plan.some((p) => p.id === id)).length;
plan.sort((a, b) => String(a.id).localeCompare(String(b.id)));
fs.mkdirSync(path.dirname(PLAN_FILE), { recursive: true });
const tmp = `${PLAN_FILE}.tmp`;
fs.writeFileSync(tmp, `${JSON.stringify(plan, null, 1)}
`);
fs.renameSync(tmp, PLAN_FILE);
console.log(
  `[seed] план фото: ${plan.length} записей (без изменений ${kept}, обновлено ${changed}, ` +
    `выкинуто старых/мёртвых ${Math.max(0, dropped)}, без живого фото ${noLive}) → ` +
    path.relative(process.cwd(), PLAN_FILE),
);
