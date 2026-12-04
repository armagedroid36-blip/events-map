/**
 * Durable-копия текстов событий в репозитории: scripts/data/event-texts.json.gz
 *
 * Зачем: описания событий жили только в базе и в прод-снимке events-full.json.
 * Когда база упала по квоте (402), первый деградировавший снимок (без описаний)
 * сам стал «эталоном» правила «не понижать» — и тексты исчезли из всех активных
 * страниц навсегда, хотя в БД они были. Теперь тексты лежат файлом в репозитории:
 * он переживает и недоступность базы, и чистый раннер CI.
 *
 * Формат (намеренно короткие ключи — файл коммитится в git):
 *   { "<event id>": { d, d_ru, d_en, w, u } }
 *     d / d_ru / d_en — description / description_ru / description_en (≤600 знаков)
 *     w — website события
 *     u — updated_at записи, из которой взяты тексты (нужен, чтобы решать,
 *         обновлять ли текст, когда новый короче старого)
 *
 * Правила:
 *   - файл ТОЛЬКО пополняется: запись по id не удаляется, даже если строка
 *     пропала из выдачи базы (событие ушло в архив/скрыто — текст остаётся);
 *   - пустые значения не пишутся и не затирают сохранённый текст;
 *   - текст обновляется, если новый непустой и (длиннее старого ИЛИ строка
 *     свежее по updated_at);
 *   - запись создаётся только там, где есть хотя бы одно описание (иначе файл
 *     раздувается пустышками и счётчик «записей» перестаёт быть осмысленным).
 *
 * Бюджет: файл обязан влезать в 900 КБ gzip (ТЗ 03.12.2026: активных событий
 * с описанием ~1411, обе локализации должны сохраниться — иначе EN-страницы
 * получат русский абзац). Если файл всё же больше, писатель сначала ужимает
 * тексты (600 → … → 200 знаков), затем оставляет одну основную локализацию и
 * только потом выбрасывает updated_at. Записи не удаляются никогда;
 * фактический выбор виден в отчёте сборки.
 * Переопределить бюджет: EVENT_TEXTS_BUDGET (байт).
 *
 * CLI: node scripts/event-texts-cache.mjs refresh
 *      (ключи из env или .env.local/.env.build/.env — как у build-events-snapshot)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Потолок описания в кэше — тот же, что в снапшоте (ТЗ: ≤ 600 знаков). */
export const TEXT_CACHE_MAX = 600;
/** При обрезке по слову не уходим ниже: абзацу на странице нужно ≥200 знаков. */
export const TEXT_CACHE_MIN = 200;
/** Путь по умолчанию; тесты и разовые прогоны переопределяют EVENT_TEXTS_CACHE. */
export const CACHE_FILE = path.resolve(
  process.env.EVENT_TEXTS_CACHE || 'scripts/data/event-texts.json.gz',
);
const SELECT = 'id,description,description_ru,description_en,website,updated_at';
const PAGE = 1000;

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Однострочный текст не длиннее max; обрезка по границе слова, но не ниже
 *  TEXT_CACHE_MIN (иначе от «короткого хвоста» абзаца не остаётся). */
export function clampText(value, max = TEXT_CACHE_MAX) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  const head = (space >= TEXT_CACHE_MIN ? cut.slice(0, space) : cut)
    .replace(/[\s,.;:—–-]+$/, '')
    .trim();
  return head || text.slice(0, max);
}

/** Сравнение updated_at: true, если next свежее prev (невалидные даты — false). */
function isNewer(next, prev) {
  const a = Date.parse(String(next || ''));
  const b = Date.parse(String(prev || ''));
  if (!Number.isFinite(a)) return false;
  if (!Number.isFinite(b)) return true;
  return a > b;
}

/** Кэш из gz-файла. Нет файла/битый/gzip битый — пустой кэш, без исключения
 *  (durable-копия не должна валить сборку). */
export function loadCache(file = CACHE_FILE) {
  try {
    const buf = fs.readFileSync(file);
    const raw = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b
      ? zlib.gunzipSync(buf).toString('utf8')
      : buf.toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (!id || !entry || typeof entry !== 'object') continue;
      const clean = {};
      for (const key of ['d', 'd_ru', 'd_en']) {
        const text = clampText(entry[key]);
        if (text) clean[key] = text;
      }
      if (hasText(entry.w)) clean.w = entry.w.trim();
      if (hasText(entry.u)) clean.u = entry.u.trim();
      if (clean.d || clean.d_ru || clean.d_en) out[id] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Бюджет файла (ТЗ: gzip ≤ 900 КБ). Русский текст в UTF-8 жмётся всего ~2 раза,
 * поэтому при тысячах событий даже 900 КБ может не хватить. Писатель подбирает
 * максимальный cap и, если не помогает, оставляет ОДИН основной текст на
 * событие (RU → оригинал → EN): durable-копия важнее второй локали, а счётчик
 * записей не уменьшается никогда.
 */
export const TEXT_CACHE_BUDGET = (() => {
  const raw = Number(process.env.EVENT_TEXTS_BUDGET);
  return Number.isFinite(raw) && raw >= 64 * 1024 ? raw : 900 * 1024;
})();
const CAP_LADDER = [600, 500, 450, 400, 350, 300, 275, 250, 225, 200];

/** Вариант кэша под cap: точные дубли (d === d_ru) выбрасываем всегда — это не
 *  потеря, а экономия; secondary:false убирает вторую локализацию; stamp:false
 *  убирает updated_at (нужен только для выбора между двумя непустыми текстами). */
function packCache(cache, cap, { secondary = true, stamp = true } = {}) {
  const out = {};
  for (const id of Object.keys(cache || {}).sort()) {
    const entry = cache[id];
    if (!entry) continue;
    let d = clampText(entry.d, cap);
    const dRu = clampText(entry.d_ru, cap);
    const dEn = clampText(entry.d_en, cap);
    if (d && (d === dRu || d === dEn)) d = '';
    const packed = {};
    if (!secondary) {
      const primary = dRu || d || dEn;
      if (primary) {
        // Метку языка не подменяем: mergeCards ищет ровно те поля, что в карточке.
        if (primary === dRu) packed.d_ru = primary;
        else if (primary === d) packed.d = primary;
        else packed.d_en = primary;
      }
    } else {
      if (dRu) packed.d_ru = dRu;
      if (d) packed.d = d;
      if (dEn && dEn !== dRu) packed.d_en = dEn;
    }
    if (hasText(entry.w)) packed.w = entry.w.trim();
    if (stamp && hasText(entry.u)) packed.u = entry.u.trim();
    if (packed.d || packed.d_ru || packed.d_en) out[id] = packed;
  }
  return out;
}

/**
 * Запись кэша: отсортированные id (стабильный diff в git), gzip, атомарно.
 * Если файл не влезает в бюджет — сначала ужимаем тексты, затем оставляем одну
 * локализацию. Ни одна запись не удаляется: «записей == событий с описанием».
 */
export function writeCache(cache, file = CACHE_FILE, { budget = TEXT_CACHE_BUDGET } = {}) {
  const attempts = [];
  let chosen = null;
  // Порядок деградации по ценности данных: сначала режем длину, потом вторую
  // локализацию, и только в крайнем случае — updated_at (он нужен лишь для
  // выбора между двумя непустыми текстами). Ни одна запись не удаляется.
  const variants = [
    { secondary: true, stamp: true },
    { secondary: false, stamp: true },
    { secondary: false, stamp: false },
  ];
  for (const variant of variants) {
    for (const cap of CAP_LADDER) {
      const packed = packCache(cache, cap, variant);
      const json = JSON.stringify(packed);
      const gz = zlib.gzipSync(Buffer.from(json), { level: 9 });
      attempts.push({ cap, ...variant, size: gz.length });
      if (gz.length <= budget) {
        chosen = { packed, json, gz, cap, ...variant };
        break;
      }
    }
    if (chosen) break;
  }
  // Ничего не влезло даже в минимальном варианте: пишем его и говорим об этом
  // громко — терять записи ради бюджета нельзя.
  if (!chosen) {
    const variant = { secondary: false, stamp: false };
    const packed = packCache(cache, CAP_LADDER.at(-1), variant);
    const json = JSON.stringify(packed);
    chosen = {
      packed,
      json,
      gz: zlib.gzipSync(Buffer.from(json), { level: 9 }),
      cap: CAP_LADDER.at(-1),
      ...variant,
      over: true,
    };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, chosen.gz);
  fs.renameSync(tmp, file);
  return {
    count: Object.keys(chosen.packed).length,
    gzip: chosen.gz.length,
    raw: Buffer.byteLength(chosen.json),
    cap: chosen.cap,
    secondary: chosen.secondary,
    stamp: chosen.stamp,
    over: Boolean(chosen.over),
    attempts,
    cache: chosen.packed,
  };
}

/**
 * Слияние строк базы в кэш (чистая функция, без файлов).
 * Возвращает новый кэш и счётчики, чтобы отчёт сборки был честным.
 */
export function mergeRows(cache, rows) {
  const next = { ...(cache || {}) };
  let added = 0;
  let updated = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (!id) continue;
    const texts = {
      d: clampText(row.description),
      d_ru: clampText(row.description_ru),
      d_en: clampText(row.description_en),
    };
    const website = hasText(row.website) ? row.website.trim() : '';
    const stamp = hasText(row.updated_at) ? row.updated_at.trim() : '';
    // Пустышка не создаёт запись. Существующую тоже не трогаем: пустое
    // значение никогда не понижает сохранённый текст.
    if (!texts.d && !texts.d_ru && !texts.d_en) continue;
    const prev = next[id];
    if (!prev) {
      const entry = {};
      for (const [key, value] of Object.entries(texts)) if (value) entry[key] = value;
      if (website) entry.w = website;
      if (stamp) entry.u = stamp;
      next[id] = entry;
      added += 1;
      continue;
    }
    const entry = { ...prev };
    const before = JSON.stringify(prev);
    const newer = isNewer(stamp, entry.u);
    for (const [key, value] of Object.entries(texts)) {
      if (!value) continue;
      const old = entry[key];
      // Новый непустой текст побеждает, только если он длиннее или строка свежее.
      if (!old || value.length > String(old).length || newer) entry[key] = value;
    }
    if (website) {
      if (!entry.w) entry.w = website;
      else if (newer && entry.w !== website) entry.w = website;
    }
    if (stamp) {
      if (!entry.u) entry.u = stamp;
      else if (newer) entry.u = stamp;
    }
    if (JSON.stringify(entry) !== before) {
      next[id] = entry;
      updated += 1;
    }
  }
  return { cache: next, added, updated };
}

/** Карточки-доноры для refById сборщика: только защищаемые поля. */
export function cacheToCards(cache) {
  const out = [];
  for (const [id, entry] of Object.entries(cache || {})) {
    if (!entry) continue;
    const card = { id };
    if (entry.d) card.description = entry.d;
    if (entry.d_ru) card.description_ru = entry.d_ru;
    if (entry.d_en) card.description_en = entry.d_en;
    if (entry.w) card.website = entry.w;
    out.push(card);
  }
  return out;
}

/** Подставить описания/сайт из кэша туда, где у карточки пусто. Ничего не
 *  затирает: это тот же принцип «не понижать», только источник — файл.
 *  Кэш по умолчанию читается из scripts/data/event-texts.json.gz. */
export function mergeCards(cards, cache = loadCache(), { descMax = TEXT_CACHE_MAX } = {}) {
  if (!Array.isArray(cards) || !cache) return cards;
  return cards.map((card) => {
    const entry = card && hasText(card.id) ? cache[card.id] : null;
    if (!entry) return card;
    const out = { ...card };
    for (const [key, value] of [
      ['description', entry.d],
      ['description_ru', entry.d_ru],
      ['description_en', entry.d_en],
    ]) {
      if (!hasText(value)) continue;
      if (!hasText(out[key])) out[key] = clampText(value, descMax);
    }
    if (!hasText(out.website) && hasText(entry.w)) out.website = entry.w;
    return out;
  });
}

function envValue(name) {
  const direct = process.env[name];
  if (direct) return direct;
  for (const file of ['.env.local', '.env.build', '.env']) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const m = text.match(new RegExp(`^\\s*${name}\\s*=\\s*(.+)$`, 'm'));
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch {
      /* файла нет */
    }
  }
  return undefined;
}

function authHeaders(key) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Prefer: 'count=none',
    'Accept-Encoding': 'gzip',
  };
}

/**
 * Пагинация REST events → слияние с кэшем → запись gz.
 * Бросает при недоступной базе: решение «не фатально» принимает сборщик.
 *
 * Два пути чтения: прямой select таблицы (нужен service-ключ либо RLS-политика
 * «read active events public» для anon) и запасной RPC list_active_events —
 * он отдаёт те же описания и website, но обрезает текст до 500 знаков. Если
 * таблица закрыта (401/403/404) или отдала 0 строк, кэш всё равно наполняется:
 * durable-копия важнее полноты одного прогона. */
export async function refresh({
  url = envValue('VITE_SUPABASE_URL') || envValue('SUPABASE_URL'),
  key =
    envValue('SUPABASE_SERVICE_ROLE') ||
    envValue('SUPABASE_SERVICE_ROLE_KEY') ||
    envValue('VITE_SUPABASE_ANON_KEY') ||
    envValue('SUPABASE_ANON_KEY'),
  file = CACHE_FILE,
  pageSize = PAGE,
  fetchImpl = fetch,
} = {}) {
  const base = String(url || '').replace(/\/$/, '');
  if (!base || !key) throw new Error('нет SUPABASE_URL / ключа');

  const collect = async (fetchPage) => {
    const rows = [];
    for (let page = 0, offset = 0; page < 100; page += 1, offset += pageSize) {
      const pageRows = await fetchPage(offset);
      if (!Array.isArray(pageRows)) throw new Error('ожидался массив строк');
      rows.push(...pageRows);
      // Защита от зацикливания: короткая страница — конец выдачи.
      if (pageRows.length < pageSize) break;
    }
    return rows;
  };

  const readTable = (offset) =>
    fetchImpl(
      `${base}/rest/v1/events?select=${SELECT}&order=id.asc&limit=${pageSize}&offset=${offset}`,
      { headers: authHeaders(key), signal: AbortSignal.timeout(60_000) },
    ).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    });

  const readRpc = (offset) =>
    fetchImpl(
      `${base}/rest/v1/rpc/list_active_events?limit=${pageSize}&offset=${offset}`,
      {
        method: 'POST',
        headers: { ...authHeaders(key), 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(60_000),
      },
    ).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    });

  let rows = [];
  let source = 'events';
  try {
    rows = await collect(readTable);
  } catch (err) {
    console.warn(`[texts] прямой select events недоступен (${err.message}) — пробую RPC`);
  }
  if (!rows.length) {
    rows = await collect(readRpc);
    source = 'list_active_events';
  }
  if (!rows.length) throw new Error('база вернула 0 строк — кэш не перезаписываю');

  const merged = mergeRows(loadCache(file), rows);
  const changed = merged.added + merged.updated;
  const result = { rows: rows.length, source, added: merged.added, updated: merged.updated, file };
  if (changed || !fs.existsSync(file)) {
    const written = writeCache(merged.cache, file);
    if (written.over) {
      console.warn(
        `[texts] кэш не влез в бюджет ${(TEXT_CACHE_BUDGET / 1024).toFixed(0)} КБ даже в одну локализацию: ` +
          `${(written.gzip / 1024).toFixed(0)} КБ`,
      );
    }
    return {
      ...result,
      count: written.count,
      gzip: written.gzip,
      cap: written.cap,
      secondary: written.secondary,
      over: written.over,
    };
  }
  return { ...result, count: Object.keys(merged.cache).length, gzip: fs.statSync(file).size };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const command = (process.argv[2] || 'refresh').toLowerCase();
  try {
    if (command !== 'refresh') throw new Error(`неизвестная команда: ${command}`);
    const stats = await refresh();
    console.log(
      `[texts] кэш текстов: ${stats.count} событий (строк ${stats.rows}, новых ${stats.added}, ` +
        `обновлено ${stats.updated}), gzip ${(stats.gzip / 1024).toFixed(0)} КБ → ${stats.file}`,
    );
  } catch (err) {
    console.warn(`[texts] кэш текстов не обновлён: ${err.message}`);
    process.exit(1);
  }
}
