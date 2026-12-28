import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
import { decodeEntities, decodeEventEntitiesAll } from './html-entities.mjs'; // сущности источников в тексте
import {
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  FULL_GZIP_BUDGET,
  mergeNoDowngrade,
  normalizeFullCard,
  snapshotMeta,
} from './lib/snapshot-merge.mjs';
import {
  CACHE_FILE as TEXT_CACHE_FILE,
  cacheToCards,
  loadCache as loadTextCache,
  mergeCards as mergeTextCards,
  refresh as refreshTextCache,
} from './event-texts-cache.mjs';
/**
 * Статический снапшот публичного списка событий: public/data/events.json
 *
 * Зачем: SPA тянет список карточек из Supabase RPC (~150 КБ gzip) на каждой
 * загрузке страницы. Трафик в основном краулерский, и он выжигает бесплатные
 * 5 ГБ egress Supabase. Снапшот публикуется вместе с сайтом на GitHub Pages
 * (там лимит мягкий), а Supabase остаётся только для авторизации, форм и
 * точечной догрузки карточки (get_public_event).
 *
 * Скрипт запускается перед `vite build` (см. package.json) и НЕ ломает сборку,
 * если ключей нет: в этом случае сайт просто читает живой RPC, как раньше.
 *
 * Ключи берутся из окружения (так в GitHub Actions) либо из .env-файлов
 * локально: VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY, при их отсутствии —
 * SUPABASE_URL / SUPABASE_SERVICE_ROLE. Service-ключ используется только здесь,
 * в браузерный бандл он не попадает (префикса VITE_ у него нет).
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';

const PAGE = 1000;
// Каталог вывода переопределяется только тестами (scripts/test-snapshot-live.mjs),
// в сборке — public/data.
const OUT_DIR = path.resolve(process.env.SNAPSHOT_OUT_DIR || 'public/data');
const OUT_FILE = path.join(OUT_DIR, 'events.json');
// Полный снимок для пре-рендера: SPA его не читает (её состав — events.json).
// Здесь описания и фото, без которых аварийные страницы событий выходили
// пустыми: 02.12.2026 на проде 1906/1906 страниц были без og:image и 1541 без
// оригинального описания.
const FULL_FILE = path.join(OUT_DIR, 'events-full.json');

function fromDotEnv(name) {
  for (const file of ['.env.local', '.env.build', '.env']) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const m = text.match(new RegExp(`^\\s*${name}\\s*=\\s*(.+)$`, 'm'));
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch {
      /* файла нет — идём дальше */
    }
  }
  return undefined;
}

const env = (name) => process.env[name] || fromDotEnv(name);

const url = env('VITE_SUPABASE_URL') || env('SUPABASE_URL');
const key =
  env('VITE_SUPABASE_ANON_KEY') ||
  env('SUPABASE_ANON_KEY') ||
  env('SUPABASE_SERVICE_ROLE');

if (!url || !key) {
  console.warn('[snapshot] нет ключей Supabase — снапшот не собираю (SPA прочитает живой RPC)');
  process.exit(0);
}

async function fetchPage(from) {
  // Пагинация — параметрами функции (миграция 20261006). Заголовок Range
  // PostgREST для неё игнорирует, поэтому запросы с Range отдавали одну и ту
  // же первую тысячу; query-параметры limit/offset тоже работают, но явные
  // аргументы читаются однозначнее.
  const res = await fetch(`${url}/rest/v1/rpc/list_active_event_cards`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'count=none',
    },
    body: JSON.stringify({ p_limit: PAGE, p_offset: from }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('ожидался массив строк');
  return rows;
}

/** Категории для карточки события (подпись в фактах, строки «Ещё события …
 *  · категория», фильтры). Раньше SPA тянула их отдельным запросом к Supabase
 *  ПОСЛЕ снимка: на мобильной сети это ~0,9 с, и первый рендер карточки ждал
 *  его (Lighthouse: observed LCP 1,94 с, симулированный 5,0 с). Теперь они
 *  лежат в том же файле, что и карточки, — отдельного запроса нет.
 *  Ошибка здесь не валит снапшот: без массива категорий SPA сходит в живой
 *  REST, как раньше. */
async function fetchCategories() {
  const res = await fetch(`${url}/rest/v1/categories?select=id,name_ru,name_en,emoji&order=id.asc`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('ожидался массив категорий');
  return rows
    .filter((c) => c && typeof c.id === 'string')
    .map((c) => ({
      id: c.id,
      name_ru: c.name_ru ?? '',
      name_en: c.name_en ?? '',
      emoji: c.emoji ?? '',
    }));
}

/** Зеркало cityPath() из src/lib/address.ts — менять синхронно. По этому пути
 *  страница события выбирает компактный снимок своего города (~50 КБ вместо
 *  187 КБ общего). */
function cityPathOf(rawCity) {
  const city = String(rawCity ?? '').toLowerCase();
  if (!city) return null;
  if (city.includes('нячанг') || city.includes('nha trang')) return 'nha-trang';
  if (city.includes('дананг') || city.includes('da nang') || city.includes('danang')) {
    return 'da-nang';
  }
  const baliKeys = [
    'бали', 'bali', 'ubud', 'убуд', 'canggu', 'чангу',
    'seminyak', 'семиньяк', 'kuta', 'кута', 'denpasar', 'gianyar',
  ];
  if (baliKeys.some((k) => city.includes(k))) return 'bali';
  // 1.24: кипрские города со своей посадочной (beta 1.23 в CityPath). Клиент
  // просит data/events-<city>.json именно для них, а раньше все они
  // сворачивались в 'cyprus' ⇒ 404 и полный снимок 235 КБ вместо своего.
  if (city.includes('никосия') || city.includes('nicosia') ||
      city.includes('lefkosia') || city.includes('lefkosa') ||
      city.includes('strovolos') || city.includes('latsia')) {
    return 'nicosia';
  }
  if (city.includes('лимасол') || city.includes('limassol') ||
      city.includes('lemesos') || city.includes('lemessos')) {
    return 'limassol';
  }
  if (city.includes('ларнака') || city.includes('larnaca') || city.includes('larnaka')) {
    return 'larnaca';
  }
  if (city.includes('пафос') || city.includes('paphos') || city.includes('pafos') ||
      city.includes('peyia') || city.includes('pegeia') || city.includes('kouklia')) {
    return 'paphos';
  }
  const cyprusKeys = [
    'кипр', 'cyprus',
    'лимасол', 'limassol', 'lemesos', 'lemessos',
    'никосия', 'nicosia', 'lefkosia', 'lefkosa', 'strovolos', 'latsia',
    'ларнака', 'larnaca', 'larnaka',
    'пафос', 'paphos', 'pafos', 'peyia', 'pegeia', 'kouklia',
    'фамагуста', 'famagusta', 'ammochostos',
    'ая-напа', 'ая напа', 'ayia napa', 'agia napa', 'ayanapa',
    'паралимни', 'paralimni', 'протарас', 'protaras', 'дериния', 'deryneia',
    'полис', 'polis', 'latchi', 'sotira', 'geroskipou',
  ];
  if (cyprusKeys.some((k) => city.includes(k))) return 'cyprus';
  return null;
}

/** Потолок событий в городском снимке.
 *  С 17.12.2026 городской файл читают не только страницы событий, но и хабы
 *  (/<city>/), «город × категория», месячные/недельные/дневные посадочные —
 *  поэтому 300 резало живой набор: у Никосии 399 активных, у Лимасола 348.
 *  Замер 17.12.2026: максимум по городам — Никосия 399, Лимасол 348, Бали 281.
 *  500 покрывает максимум с запасом; размер файла ~40-70 КБ gzip. */
const CITY_SNAPSHOT_LIMIT = 500;

/** Потолок для СТРАНОВОГО снимка (Кипр). Страна — объединение пяти городов,
 *  поэтому общий потолок 300 её режет по живому: замер 12.12.2026 на проде —
 *  /data/events-cyprus.json 300 карточек при 531 живом кипрском событии,
 *  потеряно 231 живое (первые: 2026-12-22), тогда как у Никосии и Лимасола
 *  живых 235 и 163 — они в 300 влезают целиком. Последствия: карта и лента
 *  страны показывают 300 из 531, а страница выпавшего события не находит себя
 *  в городском файле и грузит общий снимок (235 КБ gzip вместо ~90 КБ).
 *  1200 карточек ≈ 200 КБ gzip — потолок остаётся, но живой набор не режет. */
const COUNTRY_SNAPSHOT_LIMIT = 1200;

/** Реальное правило повтора (то же определение, что в archive-past.mjs):
 *  jsonb 'null', NULL и пустой объект правилом не считаются. */
function hasRule(rec) {
  return Boolean(rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.freq === 'string' && rec.freq);
}

/** Порядок карточек внутри городского снимка: сначала ЖИВЫЕ (предстоящие и
 *  регулярные), потом прошедшие.
 *
 *  Зачем (замер 1243): снимок общего файла несёт и прошедшие карточки, а потолок
 *  в 300 резал город по простой сортировке даты ПО ВОЗРАСТАНИЮ — то есть первыми
 *  в файл попадали ПРОШЕДШИЕ. У Никосии из 457 карточек в файл влезало 300, и
 *  последняя дата была 14.12.2026 при событиях до марта 2027; у Лимасола 342
 *  против 300 (хвост после 06.01.2027 не доезжал). Страница такого события
 *  своего города не находила и грузила общий снимок на 205 КБ вместо 45 КБ. */
function cityOrderKey(card, today) {
  const day = String(card.end_date || card.start_date || '').slice(0, 10);
  const live = hasRule(card.recurrence) || !day || day >= today;
  return live ? 0 : 1;
}

/** Снимки по городам: /data/events-<cityPath>.json. Нужны странице события —
 *  ей хватает своего города (маркеры, «Похожие события», даты серии), а общий
 *  файл в 187 КБ на мобильной сети грузился 0,6-1,5 с и держал карточку. */
function writeCitySnapshots(cards, categories, generatedAt) {
  // Городские пути Кипра: у четырёх городов своя посадочная, но страна
  // (/cyprus/) остаётся ОБЪЕДИНЕНИЕМ всех кипрских событий — иначе островная
  // карточка потеряет остальные города. Поэтому кипрская карточка попадает и
  // в свой город, и в общий снимок страны.
  const CYPRUS_PATHS = new Set(['cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos']);
  const groups = new Map();
  const push = (key, card) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(card);
  };
  for (const card of cards) {
    const key = cityPathOf(card.city);
    if (!key) continue;
    push(key, card);
    if (key !== 'cyprus' && CYPRUS_PATHS.has(key)) push('cyprus', card);
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const [city, list] of groups) {
    // Страновой снимок (Кипр) — объединение пяти городов: его потолок выше,
    // иначе 300 режет живой набор (см. COUNTRY_SNAPSHOT_LIMIT).
    const limit = city === 'cyprus' ? COUNTRY_SNAPSHOT_LIMIT : CITY_SNAPSHOT_LIMIT;
    const ordered = list
      .slice()
      .sort(
        (a, b) =>
          cityOrderKey(a, today) - cityOrderKey(b, today) ||
          String(a.start_date ?? '').localeCompare(String(b.start_date ?? '')) ||
          String(a.id).localeCompare(String(b.id)),
      )
      .slice(0, limit);
    const payload = {
      generated_at: generatedAt,
      source: 'list_active_event_cards',
      city,
      count: ordered.length,
      categories,
      cards: ordered,
    };
    const file = path.join(OUT_DIR, `events-${city}.json`);
    fs.writeFileSync(file, JSON.stringify(payload));
    const kb = (fs.statSync(file).size / 1024).toFixed(0);
    const past = ordered.filter((c) => cityOrderKey(c, today) === 1).length;
    const liveDays = ordered.filter((c) => cityOrderKey(c, today) === 0).map((c) => String(c.start_date ?? '').slice(0, 10));
    const lastLive = liveDays.length ? liveDays.sort().at(-1) : '';
    console.log(
      `[snapshot] ${city}: ${ordered.length} карточек (живых ${ordered.length - past}, прошедших ${past}), живые до ${lastLive}, ${kb} КБ → ${path.relative(process.cwd(), file)}`,
    );
  }
}

async function collectActiveCards() {
  const cards = [];
  const seen = new Set();
  let pages = 0;
  for (let from = 0; ; from += PAGE) {
    const rows = await fetchPage(from);
    let fresh = 0;
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || seen.has(row.id)) continue;
      seen.add(row.id);
      cards.push(row);
      fresh += 1;
    }
    pages += 1;
    // Защита от бесконечного цикла: если страница не принесла новых строк
    // (пагинация не применилась) — останавливаемся, а не крутимся до таймаута.
    if (rows.length < PAGE || fresh === 0 || pages > 50) break;
  }
  return cards;
}

async function main() {
  // Офлайн-режим городских снимков: CITY_FROM_FILE=<path> пересобирает только
  // /data/events-<city>.json из локального снимка (нужен, когда база под 402,
  // а городские файлы надо доехать до города). База не читается.
  if (process.env.CITY_FROM_FILE) {
    const doc = JSON.parse(fs.readFileSync(process.env.CITY_FROM_FILE, 'utf8'));
    const cards = Array.isArray(doc?.cards) ? doc.cards : [];
    const categories = Array.isArray(doc?.categories) ? doc.categories : [];
    if (!cards.length) throw new Error(`CITY_FROM_FILE: в ${process.env.CITY_FROM_FILE} нет cards`);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    writeCitySnapshots(cards, categories, doc?.generated_at ?? new Date().toISOString());
    process.env.SNAPSHOT_SKIP_AUX = '1'; // архив/огрг-профили из базы не тянем
    return;
  }
  // Категории тянем параллельно с карточками: ошибка по ним снапшот не валит.
  const catsPromise = fetchCategories().catch((err) => {
    console.warn(
      isQuotaError(err)
        ? 'База недоступна по квоте, пропуск'
        : `[snapshot] категории не получены (${err.message}) — SPA прочитает живой REST`,
    );
    return [];
  });
  let cards = null;
  let adoptedPayload = null;
  let dbWorked = true;
  try {
    cards = await collectActiveCards();
  } catch (err) {
    // Основной снапшот не собрался (квота/402/сеть). Прошлый файл (если он
    // есть) остаётся на месте; на чистом чекауте в Actions его нет — берём
    // прод-снапшот, иначе деплой опубликует сайт без данных.
    const had = fs.existsSync(OUT_FILE);
    dbWorked = false;
    console.log(
      isQuotaError(err)
        ? 'База недоступна по квоте, пропуск'
        : `[snapshot] ошибка: ${err.message}. ${had ? 'Оставляю прошлый снапшот.' : 'Снапшота нет.'}`,
    );
    if (!had) {
      try {
        adoptedPayload = await adoptProdSnapshot(err.message);
        cards = stripStubDescriptions(adoptedPayload.cards);
        writeCitySnapshots(cards, adoptedPayload.categories ?? [], adoptedPayload.generated_at);
      } catch (fallbackErr) {
        console.warn(`[snapshot] прод-снапшот не взят: ${fallbackErr.message}. Сайт пойдёт в живой RPC.`);
      }
    }
  }

  // Сущности источников («&amp;», «&#8217;») снимаем ДО публикации снимка:
  // витрина экранирует текст сама, иначе на странице видно «&amp;» (dot-1255).
  if (Array.isArray(cards)) cards = decodeEventEntitiesAll(cards);
  if (Array.isArray(cards)) cards = stripStubDescriptions(cards);

  const catFromDb = await catsPromise;
  // Категории из прод-файла нужны, когда база молчит: иначе карта потеряет
  // подписи категорий в фактах и фильтрах.
  const categories =
    catFromDb.length || !adoptedPayload?.categories ? catFromDb : adoptedPayload.categories;
  const activeGeneratedAt = new Date().toISOString();
  if (cards) {
    const payload = {
      generated_at: activeGeneratedAt,
      source: 'list_active_event_cards',
      count: cards.length,
      // Категории — в том же файле: карточке события они нужны для подписи в
      // фактах и строки «Ещё события … · категория», и отдельный запрос к
      // Supabase задерживал первый рендер на ~1 с (LCP).
      categories,
      cards,
    };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
    const bytes = fs.statSync(OUT_FILE).size;
    console.log(
      `[snapshot] ${cards.length} карточек, ${categories.length} категорий, ${(bytes / 1024).toFixed(0)} КБ → ${path.relative(process.cwd(), OUT_FILE)}`,
    );
    // Компактные снимки по городам для страниц событий (см. writeCitySnapshots).
    writeCitySnapshots(cards, categories, payload.generated_at);
  }

  // Полный снимок для пре-рендера. Строится всегда — и в живой сборке, и в
  // аварийной: именно из него страницы событий берут описание и фото, когда
  // БД закрыта по квоте.
  const meta = await buildFullSnapshot({ dbWorked });

  // Фото карточек в снимок карты (см. attachPhotosFromFull): без них карточка
  // после клика по пину рисовала серый скелет, пока не ответит get_public_event.
  // До attachSnapshotMeta: он дописывает payload.meta в тот же events.json.
  if (cards) attachPhotosFromFull(cards, categories, activeGeneratedAt);
  attachSnapshotMeta(meta);
}

/** Фото для карточек снимка карты: RPC list_active_event_cards фото не отдаёт,
 *  и карточка после клика по пину показывала серый скелет, пока не ответит
 *  get_public_event (из РФ этот RPC идёт 3-10 с, бывает 20+: «картинки не
 *  подгружаются»). Берём фото из полного снимка (events-full.json — там они уже
 *  есть, по одному на карточку) и переписываем снимки карты (events.json и
 *  городские): превью появляется сразу, полный объект get_public_event
 *  догружает описание/контакты как раньше. Полного снимка нет — не трогаем. */
function attachPhotosFromFull(cards, categories, generatedAt) {
  const full = cardsOf(readJsonFile(FULL_FILE));
  if (!full || !full.length) return;
  const photoById = new Map();
  for (const f of full) {
    const ph = Array.isArray(f?.photos) ? f.photos.filter((p) => typeof p === 'string' && p.trim()) : [];
    if (f?.id && ph.length) photoById.set(String(f.id), ph.slice(0, 3));
  }
  if (!photoById.size) return;
  let withPhoto = 0;
  for (const c of cards) {
    const ph = photoById.get(String(c.id));
    if (ph && ph.length) {
      c.photos = ph;
      withPhoto += 1;
    } else if (!Array.isArray(c.photos)) {
      c.photos = [];
    }
  }
  const payload = {
    generated_at: generatedAt,
    source: 'list_active_event_cards',
    count: cards.length,
    categories,
    cards,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
  writeCitySnapshots(cards, categories, generatedAt);
  console.log(`[snapshot] фото карточек из events-full: ${withPhoto} из ${cards.length}`);
}

/* ------------------------------------------------------------------ */
/*  public/data/events-full.json — полный снимок для пре-рендера       */
/* ------------------------------------------------------------------ */

const PROD_FULL_URL =
  process.env.SNAPSHOT_PROD_FULL_URL || 'https://mypins.site/data/events-full.json';

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Массив карточек из файла: снимки пишутся как { cards }, архив — как { events }. */
function cardsOf(payload) {
  const list = Array.isArray(payload) ? payload : payload?.cards ?? payload?.events;
  return Array.isArray(list) ? list : null;
}

import { stripStubDescriptions as stripStubRows } from './facts-placeholder.mjs';

function stripStubDescriptions(cards) {
  const { cards: out, stripped } = stripStubRows(cards);
  if (stripped) console.log(`[snapshot] заглушек «Venue/Адрес/Начало» в описаниях: ${stripped} → пусто`);
  return out;
}

/** Сколько карточек несут хоть какое-то описание (для отчёта о кэше). */
function countWithDescription(cards) {
  return (Array.isArray(cards) ? cards : []).filter((row) =>
    [row?.description, row?.description_ru, row?.description_en].some(
      (v) => typeof v === 'string' && v.trim(),
    ),
  ).length;
}

/** Живой полный набор: RPC list_active_events, пагинация limit/offset.
 *  Отдаёт description* (обрезаны в RPC до 500 символов), photos, website —
 *  то есть всё, чего нет в облегчённом list_active_event_cards. */
async function fetchFullPage(from) {
  const res = await fetch(`${url}/rest/v1/rpc/list_active_events?limit=${PAGE}&offset=${from}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'count=none',
    },
    body: '{}',
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('ожидался массив строк');
  return rows;
}

async function collectFullFromDb() {
  const all = [];
  const seen = new Set();
  for (let from = 0; ; from += PAGE) {
    const rows = await fetchFullPage(from);
    let fresh = 0;
    for (const row of rows) {
      const id = String(row?.id ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      all.push(row);
      fresh += 1;
    }
    if (rows.length < PAGE || fresh === 0) break;
  }
  return all;
}

/** Прод-снимок: главный донор правила «не понижать». Отдаётся GitHub Pages
 *  (мягкий лимит), поэтому доступен и когда база закрыта по квоте. */
async function fetchProdFull() {
  const res = await fetch(PROD_FULL_URL, {
    headers: { 'User-Agent': 'hermes-dot-events/1.0' },
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const cards = cardsOf(await res.json());
  if (!cards || cards.length < 50) {
    throw new Error(`подозрительно мало карточек: ${cards ? cards.length : 'нет массива'}`);
  }
  return cards;
}

/** Уложить снимок в бюджет gzip: описания режем от 600 знаков вниз (не ниже
 *  200 — абзацу на странице нужно минимум 200). Возвращает готовые карточки. */
function fitToBudget(sourceCards, refById) {
  const build = (descMax) => {
    const cards = [];
    for (const row of sourceCards) {
      const card = normalizeFullCard(row, { descMax });
      if (!card) continue;
      const ref = refById.get(card.id);
      cards.push(ref ? mergeNoDowngrade(card, ref, { descMax }) : card);
    }
    return cards;
  };
  let descMax = DESCRIPTION_MAX;
  let cards = build(descMax);
  for (;;) {
    const json = JSON.stringify({ cards });
    if (zlib.gzipSync(Buffer.from(json)).length <= FULL_GZIP_BUDGET || descMax <= DESCRIPTION_MIN) {
      return { cards, descMax };
    }
    descMax -= 50;
    cards = build(descMax);
  }
}

/** План фото (scripts/data/photo-plan.json, лежит в репозитории) — локальный
 *  донор фото на случай, когда база и прод-снимок фото не отдали: id события →
 *  URL фото, собранный из базы раньше. Без него аварийная сборка теряла и те
 *  фото, что уже были в плане. */
function readPhotoPlanCards() {
  const list = cardsOf(readJsonFile(path.resolve('scripts/data/photo-plan.json')));
  if (!list) return null;
  const out = [];
  for (const item of list) {
    const photo = typeof item?.photo === 'string' ? item.photo.trim() : '';
    if (!item?.id || !photo) continue;
    out.push({ id: String(item.id), photos: [photo] });
  }
  return out.length ? out : null;
}

async function buildFullSnapshot({ dbWorked }) {
  // Доноры «не понижать»: прод-снимок (мягкий лимит Pages) и прошлая сборка.
  let prodCards = null;
  try {
    prodCards = await fetchProdFull();
  } catch (err) {
    console.warn(`[snapshot] events-full с прода не взят: ${err.message}`);
  }
  const prevLocal = cardsOf(readJsonFile(FULL_FILE));
  // Durable-копия текстов из репозитория (scripts/data/event-texts.json.gz).
  // Единственный донор, который переживает и квоту Supabase, и чистый раннер CI:
  // прод-снимок к моменту аварии уже сам без описаний, локальной прошлой сборки
  // в Actions нет вовсе.
  const textCache = loadTextCache();
  const textCacheSize = Object.keys(textCache).length;
  if (textCacheSize) {
    console.log(
      `[snapshot] кэш текстов: ${textCacheSize} записей (${path.relative(process.cwd(), TEXT_CACHE_FILE)})`,
    );
  }

  let sourceCards = null;
  let mode = 'fallback';
  if (dbWorked) {
    try {
      const rows = await collectFullFromDb();
      if (rows.length) {
        sourceCards = rows;
        mode = 'live';
      }
    } catch (err) {
      console.warn(
        isQuotaError(err)
          ? '[snapshot] events-full: база недоступна — беру прод-снимок'
          : `[snapshot] events-full: RPC list_active_events не ответил (${err.message}) — беру прод-снимок`,
      );
    }
  }
  if (!sourceCards && prodCards) {
    sourceCards = prodCards;
    mode = 'prod';
  }
  if (!sourceCards) {
    const localActive = cardsOf(readJsonFile(OUT_FILE));
    if (localActive && localActive.length >= 50) {
      sourceCards = localActive;
      mode = 'fallback';
    }
  }
  if (!sourceCards || !sourceCards.length) {
    console.warn('[snapshot] events-full: нет источника (ни БД, ни прод, ни events.json) — файл не пишу');
    return null;
  }

  // Аварийная сборка без durable-копии текстов не публикуется: 03.12.2026 так
  // на прод уехал снимок без описаний — и он же стал эталоном «не понижать»,
  // после чего тексты исчезли со всех страниц. Лучше красный прогон с внятным
  // сообщением, чем тихая публикация пустых страниц.
  if (String(process.env.SEO_SNAPSHOT_FALLBACK || '') === '1' && mode !== 'live' && !textCacheSize) {
    console.error(
      '[snapshot] ОШИБКА: аварийная сборка (SEO_SNAPSHOT_FALLBACK=1) без durable-кэша текстов — ' +
        'scripts/data/event-texts.json.gz отсутствует или пуст, описания неоткуда взять. ' +
        'Засев: node scripts/seed-event-texts-from-dump.mjs (локально, из дампа базы).',
    );
    process.exit(1);
  }

  // Аварийный режим: у прод-снимка и events.json описаний уже нет (первая
  // деградировавшая сборка стала эталоном «не понижать»). Возвращаем тексты
  // из кэша репозитория прямо в источник — до нормализации и бюджета gzip.
  if (mode !== 'live' && textCacheSize) {
    const before = countWithDescription(sourceCards);
    sourceCards = mergeTextCards(sourceCards, textCache, { descMax: DESCRIPTION_MAX });
    const after = countWithDescription(sourceCards);
    console.log(
      `[snapshot] тексты из кэша: карточек с описанием ${before} → ${after} (режим ${mode})`,
    );
  }

  // Эталон по id: прод-снимок, затем прошлая локальная сборка — поля защиты
  // добираются по приоритету. Нормализуем доноров заранее, чтобы сравнивать
  // одинаково усечённые описания. Кэш текстов из репозитория — последний донор:
  // он нужен именно тогда, когда остальные уже без описаний.
  const refById = new Map();
  for (const donor of [prevLocal, prodCards, readPhotoPlanCards(), cacheToCards(textCache)]) {
    if (!donor || donor === sourceCards) continue;
    for (const row of donor) {
      const card = normalizeFullCard(row, { descMax: DESCRIPTION_MAX });
      if (!card) continue;
      const known = refById.get(card.id);
      refById.set(card.id, known ? mergeNoDowngrade(known, card) : card);
    }
  }

  const { cards: rawCards, descMax } = fitToBudget(sourceCards, refById);
  // Сущности источников («&amp;», «&#8217;») снимаем и здесь: lite-снимок их
  // чистит в main(), а полный собирается своим путём и до 08.12.2026 публиковал
  // адреса/названия с сущностями → на странице события печаталось «Lady&#8217;s».
  const cards = decodeEventEntitiesAll(rawCards);
  const meta = snapshotMeta(cards, { mode, referenceCards: [...refById.values()], descMax });
  const payload = {
    generated_at: new Date().toISOString(),
    source: mode === 'live' ? 'list_active_events' : mode === 'prod' ? PROD_FULL_URL : 'events.json',
    mode,
    count: cards.length,
    meta,
    cards,
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(FULL_FILE, JSON.stringify(payload));
  const kb = (fs.statSync(FULL_FILE).size / 1024).toFixed(0);
  const gzKb = (zlib.gzipSync(fs.readFileSync(FULL_FILE)).length / 1024).toFixed(0);
  // Обязательная строка отчёта (её ищут в build.log при разборе аварийной сборки).
  console.log(
    `[snapshot] карточек ${cards.length}, с описанием ${meta.with_description}, с фото ${meta.with_photos}, режим: ${mode}`,
  );
  console.log(
    `[snapshot] events-full: ${kb} КБ (gzip ${gzKb} КБ), описания ≤${descMax} знаков, ` +
      `degraded=${meta.degraded}, missing=[${meta.missing.join(', ')}]`,
  );
  // Живая база: пополняем durable-копию текстов (файл коммитит CI отдельным
  // шагом). Ошибка кэша сборку не валит — остаётся прошлая копия.
  if (dbWorked) {
    try {
      const stats = await refreshTextCache({ url, key });
      console.log(
        `[snapshot] кэш текстов: ${stats.count} событий (${stats.source}, строк ${stats.rows}, ` +
          `новых ${stats.added}, обновлено ${stats.updated}), gzip ${(stats.gzip / 1024).toFixed(0)} КБ` +
          (stats.cap
            ? `, описания ≤${stats.cap}${stats.secondary ? '' : ', одна локализация (бюджет)'}`
            : ''),
      );
    } catch (err) {
      console.warn(`[snapshot] кэш текстов не обновлён: ${err.message}`);
    }
  }
  return meta;
}

/** meta пишется в ОБА файла: по ней видно, что сборка была аварийной и каких
 *  полей не хватает (SPA её игнорирует). */
function attachSnapshotMeta(meta) {
  const value = meta || { degraded: true, missing: ['photos', 'description'], mode: 'none' };
  try {
    const payload = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    payload.meta = value;
    fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
  } catch (err) {
    console.warn(`[snapshot] meta в events.json не записана: ${err.message}`);
  }
}

/** Аварийный источник снапшота, когда БД недоступна (квота/402/сеть):
 *  текущий файл с прода. Он отдаётся GitHub Pages (мягкий лимит), проверен
 *  временем и содержит реальные карточки — это НЕ выдуманные данные. Без него
 *  деплой статики во время блока квоты публиковал бы сайт без data/events.json
 *  (файл в .gitignore, в Actions его нет) и карта пустела бы досрочно. */
const PROD_SNAPSHOT_URL =
  process.env.SNAPSHOT_PROD_EVENTS_URL || 'https://mypins.site/data/events.json';

async function adoptProdSnapshot(reason) {
  const why = isQuotaError(reason) ? 'База недоступна по квоте, пропуск' : reason;
  console.warn(`[snapshot] БД недоступна (${why}) — беру текущий снапшот с прода`);
  const res = await fetch(PROD_SNAPSHOT_URL, {
    headers: { 'User-Agent': 'hermes-dot-events/1.0' },
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`прод-снапшот HTTP ${res.status}`);
  const payload = await res.json();
  if (!payload || !Array.isArray(payload.cards) || payload.cards.length < 50) {
    throw new Error(`прод-снапшот подозрителен: карточек ${payload?.cards?.length ?? 'нет'}`);
  }
  console.log(
    `[snapshot] взят снапшот прода: ${payload.cards.length} карточек, generated_at ${payload.generated_at} (данные не свежие, но настоящие)`,
  );
  return payload;
}

/**
 * Архив прошедших событий → public/data/archive.json.
 *
 * Зачем отдельный файл: при недоступной БД пре-рендер раньше просто не писал
 * архивные страницы, и прод терял их пачкой (09.11.2026 sitemap упал с 5830
 * до 2790 loc, 3 028 URL стали 404). Теперь архив едет вместе со статикой.
 *
 * Источники по убыванию достоверности:
 *   1) RPC list_past_events (живая БД);
 *   2) public/data/archive.json на проде (GitHub Pages, реальные данные);
 *   3) scripts/data/archive-seed.json.gz — резервная копия базы от 09.11.2026.
 * generated_at никогда не подменяем: у источников 2–3 он свой.
 */
const ARCHIVE_FILE = path.join(OUT_DIR, 'archive.json');
// Облегчённая копия для SPA: полный archive.json (17 МБ) браузеру не нужен,
// а страница архивного события иначе рисует «Событие не найдено» — для Google
// это Soft 404, для человека тупик. Поля те же, описания обрезаны до 300 симв.
const ARCHIVE_LITE_FILE = path.join(OUT_DIR, 'archive-lite.json');
const ARCHIVE_LITE_FIELDS = [
  'id', 'title', 'title_ru', 'title_en', 'description', 'description_ru', 'description_en',
  'city', 'country', 'address', 'lat', 'lng', 'start_date', 'end_date', 'start_time',
  'end_time', 'price', 'currency', 'donation', 'category_id', 'source_lang', 'photos',
  'owner_id', 'slug_ru', 'slug_en', 'status', 'recurrence',
];

// Хэш шарда: тот же алгоритм, что в src/lib/legacyEvents.ts — браузер тянет
// один шард (~1,2 МБ) вместо общего файла на 9 МБ.
const ARCHIVE_SHARDS = 8;
function archiveShardOf(id) {
  const s = String(id || '').toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % ARCHIVE_SHARDS;
}

function writeArchiveLite(payload) {
  const buckets = Array.from({ length: ARCHIVE_SHARDS }, () => []);
  for (const e of payload.events || []) {
    const o = {};
    for (const k of ARCHIVE_LITE_FIELDS) {
      if (e[k] === undefined || e[k] === null) continue;
      const raw = /^description/.test(k) ? String(e[k]).slice(0, 300) : e[k];
      o[k] = typeof raw === 'string' ? decodeEntities(raw) : raw;
    }
    if (Array.isArray(o.photos)) o.photos = o.photos.slice(0, 1);
    buckets[archiveShardOf(e.id)].push(o);
  }
  for (let i = 0; i < ARCHIVE_SHARDS; i += 1) {
    const file = ARCHIVE_LITE_FILE.replace('.json', `-${i}.json`);
    fs.writeFileSync(file, JSON.stringify({ generated_at: payload.generated_at, shard: i, count: buckets[i].length, events: buckets[i] }));
  }
  return buckets.reduce((n, b) => n + b.length, 0);
}
const ORGS_FILE = path.join(OUT_DIR, 'orgs.json');
const ARCHIVE_SEED = path.resolve('scripts/data/archive-seed.json.gz');
const ORGS_SEED = path.resolve('scripts/data/orgs.json');
const PROD_ARCHIVE_URL = 'https://mypins.site/data/archive.json';
const PROD_ORGS_URL = 'https://mypins.site/data/orgs.json';
// Ограничение только как страховка от бесконечного набора: режем НЕ по 6000.
// 13.11.2026 выяснилось, что slice(0,6000) выбрасывал 428 архивных событий,
// чьи URL были в sitemap 06–09.11 → 404 и потеря индекса.
const ARCHIVE_SAFETY_LIMIT = 20000;
const PAST_PAGE = 1000;

function archiveOrder(a, b) {
  const da = (a.end_date || a.start_date || '').slice(0, 10);
  const db = (b.end_date || b.start_date || '').slice(0, 10);
  if (da !== db) return da < db ? 1 : -1;
  const sa = (a.start_date || '').slice(0, 10);
  const sb = (b.start_date || '').slice(0, 10);
  if (sa !== sb) return sa < sb ? 1 : -1;
  return String(a.id).localeCompare(String(b.id));
}

async function fetchArchiveFromDb() {
  const all = [];
  const seen = new Set();
  for (let from = 0; ; from += PAST_PAGE) {
    const res = await fetch(`${url}/rest/v1/rpc/list_past_events?limit=${PAST_PAGE}&offset=${from}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'count=none',
      },
      body: '{}',
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error('ожидался массив строк');
    let fresh = 0;
    for (const row of rows) {
      const id = String(row?.id ?? '').toLowerCase();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      all.push(row);
      fresh += 1;
    }
    if (rows.length < PAST_PAGE || fresh === 0) break;
  }
  return all;
}

function readJsonGz(file) {
  try {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  } catch {
    return null;
  }
}

async function fetchJson(urlOrNull, minCount) {
  if (!urlOrNull) return null;
  const res = await fetch(urlOrNull, {
    headers: { 'User-Agent': 'hermes-dot-events/1.0' },
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();
  const list = Array.isArray(payload) ? payload : payload?.events;
  if (!Array.isArray(list) || list.length < minCount) {
    throw new Error(`подозрительно мало записей: ${Array.isArray(list) ? list.length : 'нет'}`);
  }
  return payload;
}

async function buildArchive() {
  let payload = null;
  let source = '';
  try {
    const rows = await fetchArchiveFromDb();
    if (rows.length > 0) {
      const prev = fs.existsSync(ARCHIVE_FILE)
        ? JSON.parse(fs.readFileSync(ARCHIVE_FILE, 'utf8'))
        : null;
      const merged = new Map();
      for (const r of Array.isArray(prev?.events) ? prev.events : []) merged.set(String(r.id).toLowerCase(), r);
      for (const r of rows) merged.set(String(r.id).toLowerCase(), r);
      const mergedAll = [...merged.values()].sort(archiveOrder);
      const events = mergedAll.slice(0, ARCHIVE_SAFETY_LIMIT);
      payload = { generated_at: new Date().toISOString(), count: events.length, events, total_all: mergedAll.length };
      source = 'list_past_events';
    }
  } catch (err) {
    console.warn(
      isQuotaError(err) || /HTTP 40[0-9]/.test(err.message)
        ? `[snapshot] архив: база недоступна — ${isQuotaError(err) ? 'квота' : err.message}`
        : `[snapshot] архив: ошибка ${err.message}`,
    );
  }
  if (!payload) {
    // Прод-файл может быть усечён прошлыми сборками (6000), а затравка —
    // полная: объединяем по id, свежие записи прода перекрывают затравку.
    let prod = null;
    try {
      prod = await fetchJson(PROD_ARCHIVE_URL, 50);
      source = 'прод';
    } catch (err) {
      console.warn(`[snapshot] архив с прода не взят: ${err.message}`);
    }
    const seed = readJsonGz(ARCHIVE_SEED);
    if (prod && seed) {
      const merged = new Map();
      for (const r of seed.events || []) merged.set(String(r.id).toLowerCase(), r);
      for (const r of prod.events || []) merged.set(String(r.id).toLowerCase(), r);
      const mergedAll = [...merged.values()].sort(archiveOrder);
      const events = mergedAll.slice(0, ARCHIVE_SAFETY_LIMIT);
      payload = { generated_at: prod.generated_at, count: events.length, events, total_all: mergedAll.length };
      source = 'прод + затравка';
    } else if (prod) {
      payload = prod;
      payload.total_all = (prod.events || []).length;
    } else if (seed) {
      payload = seed;
      payload.total_all = (seed.events || []).length;
      source = 'затравка резервной копии';
    } else {
      console.warn('[snapshot] archive-snapshot отсутствует — архивные страницы будут сняты');
      return;
    }
  }
  const allEvents = payload.events || [];
  const totalAll = Number.isFinite(payload.total_all) ? payload.total_all : allEvents.length;
  const lastKept = allEvents[allEvents.length - 1];
  const oldestCut =
    totalAll > allEvents.length && lastKept ? lastKept.end_date || lastKept.start_date || '—' : '—';
  // Обязательная строка отчёта — всегда, даже когда усечения нет.
  console.log(
    `[snapshot] архив: всего ${totalAll}, опубликовано ${allEvents.length}, обрезано ${totalAll - allEvents.length} (старейшее ${oldestCut})`,
  );
  delete payload.total_all;
  fs.writeFileSync(ARCHIVE_FILE, JSON.stringify(payload));
  writeArchiveLite(payload);
  const kb = (fs.statSync(ARCHIVE_FILE).size / 1024).toFixed(0);
  console.log(
    `[snapshot] архив (${source}): ${allEvents.length} записей, ${kb} КБ, generated_at ${payload.generated_at} → public/data/archive.json`,
  );
}

async function buildOrgs() {
  let payload = null;
  let source = '';
  try {
    const res = await fetch(`${url}/rest/v1/rpc/list_public_orgs`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'count=none',
      },
      body: '{}',
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const rows = await res.json();
    if (Array.isArray(rows)) {
      payload = {
        generated_at: new Date().toISOString(),
        count: rows.length,
        orgs: rows.map((r) => ({
          owner_id: r.id,
          display_name: r.display_name,
          bio: r.bio,
          avatar_url: r.avatar_url,
          contacts_public: r.contacts_public ?? false,
        })),
      };
      source = 'list_public_orgs';
    }
  } catch (err) {
    console.warn(`[snapshot] организаторы: база недоступна (${isQuotaError(err) ? 'квота' : err.message})`);
  }
  if (!payload) {
    try {
      payload = await fetchJson(PROD_ORGS_URL, 1);
      source = 'прод';
    } catch (err) {
      console.warn(`[snapshot] orgs.json с прода не взят: ${err.message}`);
    }
  }
  if (!payload) {
    try {
      const seed = JSON.parse(fs.readFileSync(ORGS_SEED, 'utf8'));
      const orgs = Array.isArray(seed) ? seed : seed?.orgs;
      if (Array.isArray(orgs)) {
        payload = { generated_at: seed.generated_at ?? null, count: orgs.length, orgs };
        source = 'затравка резервной копии';
      }
    } catch {
      /* затравки нет — просто пропускаем */
    }
  }
  if (!payload) {
    console.warn('[snapshot] orgs-snapshot отсутствует — страницы организаторов будут сняты');
    return;
  }
  fs.writeFileSync(ORGS_FILE, JSON.stringify(payload));
  console.log(
    `[snapshot] организаторы (${source}): ${(payload.orgs || []).length} профилей → public/data/orgs.json`,
  );
}

main()
  .catch(async (err) => {
    // Сборку не валим: прошлые снапшоты (если есть) остаются на месте.
    console.log(
      isQuotaError(err)
        ? 'База недоступна по квоте, пропуск'
        : `[snapshot] ошибка: ${err.message}. Снапшоты не обновлены.`,
    );
    // Непредвиденный сбой: полного снимка может не быть вовсе. Пробуем собрать
    // его из прод-файла/локальных источников — иначе страницы событий опять
    // останутся без описания и фото.
    if (!fs.existsSync(FULL_FILE)) {
      try {
        attachSnapshotMeta(await buildFullSnapshot({ dbWorked: false }));
      } catch (fallbackErr) {
        console.warn(`[snapshot] events-full не собран: ${fallbackErr.message}`);
      }
    }
  })
  // Архив и профили организаторов собираем В ЛЮБОМ СЛУЧАЕ: даже когда основной
  // снапшот взят с прода, страницы прошедших событий и организаторов должны
  // остаться на проде (иначе sitemap сжимается вдвое).
  .then(async () => {
    // Тестовый прогон сборщика (scripts/test-snapshot-live.mjs) не должен
    // тянуть 30-мегабайтный архив и профили организаторов.
    if (String(process.env.SNAPSHOT_SKIP_AUX || '') === '1') return;
    await buildArchive();
    await buildOrgs();
  })
  .catch((e) => console.warn(`[snapshot] архив/организаторы не записаны: ${e.message}`))
  .finally(() => process.exit(0));
