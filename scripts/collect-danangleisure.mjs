// Сборщик событий Вьетнама: Danang Leisure (danangleisure.com) → база Supabase.
//
// Почему этот источник: у Вьетнама до него были только Telegram-каналы афиш
// (collect-tg.mjs) и разовые театральные шоу (collect-theatres.mjs). Danang Leisure —
// городской сайт Дананга на WordPress + Modern Events Calendar (плагин MEC): страница
// события несёт готовый JSON-LD `Event` (startDate/endDate с офсетом +07:00, location
// name/address, offers.price/currency, description) — координат в разметке НЕТ.
//
// Как собираем:
//  1) GET /wp-json/wp/v2/mec-events?per_page=100&after=<сегодня-180д> — список событий,
//     добавленных за полгода (у сайта ~1300 записей всего, но свежих десятки; брать все
//     нельзя — плагин не отдаёт дату события в REST, приходится читать страницы);
//  2) страница события → JSON-LD Event → дата/время/площадка/адрес/цена/описание;
//  3) город: только Дананг. События Хойана (адрес/площадка «Hoi An», «Hội An») в наш
//     город не кладём — Хойана на сайте нет (30 км от Дананга), искажать карту нельзя;
//  4) координат в разметке нет ⇒ Nominatim по адресу/площадке (countrycodes=vn), точка
//     принимается только рядом с Данангом (±0.6°), иначе пин = центр Дананга (fallback).
//
// Питфолы источника (замер 29.12.2026):
//  - в /wp-json/wp/v2/mec-events НЕТ даты события (только дата публикации) — дата только
//    на странице события;
//  - даты некоторых экспозиций без времени («2026-11-29 → 2027-01-31») — это интервал;
//  - у части событий цена 0 — бесплатный вход (offers.price=0,currency=VND);
//  - у событий в Hoi An в location.address «Hội An, Quang Nam» — отсекаем.
//
// Переменные окружения: SUPABASE_URL (или VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE.
// DRY_RUN=1 — печать без вставки. ONLY_LIMIT=N — сколько страниц максимум разобрать.
import { isQuotaError, quotaSkip } from './lib/quota.mjs';
import { createClient } from '@supabase/supabase-js';
import { selectAll } from './db-rows.mjs';
import { cleanCurrency } from './currency.mjs';
import { cleanStartTime } from './start-time-stub.mjs';
import { cleanEndTime } from './end-time-guard.mjs';
import { stripInvisible, cleanCardText } from './text-safe.mjs';
import { cleanPhotoList } from './event-photo.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const BASE = 'https://danangleisure.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
// Nominatim блокирует браузерные UA (629) — у геокодера свой идентифицирующий UA.
const GEO_UA = 'hermes-dot-events/1.0 (mypins.site)';

const CITY = 'Дананг';
const CITY_CENTER = { lat: 16.058954, lng: 108.219484 };
const DAYS_AHEAD = Number(process.env.DAYS_AHEAD || 120);
const LIST_DAYS_BACK = Number(process.env.DL_LIST_DAYS_BACK || 180);
const PAGES_MAX = Number(process.env.ONLY_LIMIT || 120);
const DRY_RUN = process.env.DRY_RUN === '1';

// ===== Категории по названию/описанию (источник типов не даёт) =====
const CAT_RULES = [
  [/pub crawl|bar crawl|party|night ?club|club night|rave|techno|halloween|halloween party|dj\b|dance|ecstatic/i, 'party'],
  [/concert|live music|music|jazz|band|orchestra|symphon|singer|gig\b/i, 'concert'],
  [/exhib|gallery|art\b|museum|paint|sculpture/i, 'exhibition'],
  [/show|theatre|theater|performance|circus|magic/i, 'show'],
  [/brunch|dinner|buffet|food|wine|tasting|bbq|cooking|market|beer|cocktail/i, 'food'],
  [/yoga|meditat|breath|wellness|spa|pilates|sound healing|sound bath|qigong|qaigong/i, 'wellness'],
  [/run\b|race|marathon|surf|fitness|football|soccer|padel|pickleball|tennis|crossfit|swim|yoga class/i, 'sport'],
  [/workshop|masterclass|master class|class|course|training|seminar/i, 'workshop'],
  [/festival|carnival|fair|holiday|new year|christmas|tet|tết/i, 'festival'],
  [/\bquiz\b|trivia|board game|game|bingo|karaoke/i, 'games'],
  [/conference|summit|forum|talk|lecture|meetup|networking/i, 'conference'],
];

function pickCategory(text) {
  const s = String(text || '');
  for (const [re, cat] of CAT_RULES) if (re.test(s)) return cat;
  return 'festival';
}

// ===== Утилиты =====
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    // percent-кодированный амперсанд в JSON-LD («Festive Dining %26 New Year»)
    .replace(/%26/g, '&')
    .replace(/%27/g, "'")
    .replace(/%22/g, '"');
}

function todayVn() {
  // UTC+7 — локальная дата Вьетнама
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

async function fetchText(url, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en,vi;q=0.8' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (!res.ok) return null;
    return await res.text();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** JSON-LD `Event` со страницы (в MEC он лежит отдельным блоком, в @graph нет). */
function parseEventLd(html) {
  const blocks = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) blocks.push(m[1]);
  const stack = [];
  for (const raw of blocks) {
    try { stack.push(JSON.parse(raw.trim())); } catch { /* бывают комментарии и BOM */ }
  }
  const out = [];
  let guard = 0;
  while (stack.length && guard < 500) {
    guard++;
    const node = stack.shift();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) { stack.push(...node); continue; }
    const t = node['@type'];
    const types = Array.isArray(t) ? t : [t];
    if (types.some((x) => String(x).toLowerCase() === 'event')) out.push(node);
    for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item', 'subEvent']) {
      if (node[key]) stack.push(node[key]);
    }
  }
  return out[0] || null;
}

/**
 * Даты MEC на danangleisure: в JSON-LD время сдвинуто на +7 ч относительно того, что
 * печатает сама страница (проверено 29.12.2026: Esco Beach NYE — страница «Dec 31 2026,
 * 9:00 pm – 3:00 am», JSON-LD «2027-01-01T04:00+07:00 → 10:00»; Furama — страница «Dec 31»,
 * JSON-LD «2027-01-01T03:30»; Christmas Cabaret — страница «Dec 19», JSON-LD «2026-12-20T03:00»).
 * Поэтому берём время JSON-LD, вычитаем 7 ч и получаем локальные дату/время площадки.
 * Даты без времени (экспозиции «2026-11-29 → 2027-01-31») не сдвигаем.
 */
function splitLocal(iso) {
  const s = String(iso || '');
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return null;
  if (!m[2]) return { date: m[1], time: null };
  const dt = new Date(`${m[1]}T${m[2]}:${m[3]}:00Z`);
  dt.setUTCHours(dt.getUTCHours() - 7);
  const date = dt.toISOString().slice(0, 10);
  const time = `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`;
  return { date, time: time === '00:00' ? null : time };
}

function ldPlace(ev) {
  const loc = ev.location;
  const place = Array.isArray(loc) ? loc[0] : loc;
  if (!place) return { name: null, addr: null };
  const a = place.address;
  const addr = typeof a === 'string' ? a : (a && typeof a === 'object'
    ? [a.streetAddress, a.addressLocality, a.addressRegion].filter(Boolean).join(', ')
    : null);
  return { name: place.name || null, addr: addr || null };
}

function ldPrice(ev) {
  const offers = Array.isArray(ev.offers) ? ev.offers[0] : ev.offers;
  if (!offers) return { price: null, currency: null };
  const p = offers.price != null ? Number(offers.price) : (offers.lowPrice != null ? Number(offers.lowPrice) : null);
  return { price: Number.isFinite(p) ? p : null, currency: cleanCurrency(offers.priceCurrency || null) };
}

function ldImage(ev, html) {
  const img = ev.image;
  const first = Array.isArray(img) ? img[0] : img;
  if (first && typeof first === 'string') return first;
  if (first && typeof first === 'object' && first.url) return String(first.url);
  const og = html && html.match(/<meta property="og:image" content="([^"]+)"/);
  return og ? og[1] : null;
}

/** Блок описания MEC на странице события (JSON-LD у сайта бывает обрезан). */
function pageDescription(html) {
  const s = String(html || '');
  const m = s.match(/<div[^>]*class="[^"]*mec-single-event-description[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<div|<section|<\/article|<footer)/i);
  if (!m) return null;
  const text = cleanCardText(decodeEntities(
    m[1]
      .replace(/<\/(?:p|h[1-6]|li|div)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  ));
  if (!text || text.length < 40) return null;
  return text.slice(0, 3000);
}

/** Похоже ли место на Хойан (на сайте города нет). */
function isHoiAn(...parts) {
  const s = parts.filter(Boolean).join(' ').toLowerCase();
  return /hoi ?an|hội ?an|hoian/.test(s);
}

// ===== Гейт «геокодер вернул площадку» (класс 1907: 11 разных площадок на центре) =====
// Nominatim по имени/адресу отдаёт и НЕ площадки: дороги (highway), границы (boundary),
// центроиды городов/районов (place), реки (waterway). Такая точка — не место события.
// Плюс точка обязана называть хоть одно слово запроса (иначе это чужой POI: по «Piano Piano»
// геокодер нашёл музыкальную школу «Uri Piano»).
const GEO_REJECT_CATEGORY = new Set(['highway', 'boundary', 'place', 'waterway', 'railway', 'route']);
const GEO_STOP_TOKENS = new Set(['da', 'nang', 'vietnam', 'viet', 'nam', 'street', 'st', 'ward', 'pho', 'duong', 'road', 'city', 'tinh', 'thanh', 'quan', 'huyen', 'tp', 'the', 'and']);

function geoNoDiacritics(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

function geoNameTokens(s) {
  return geoNoDiacritics(s).split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !GEO_STOP_TOKENS.has(t));
}

/** Годится ли попадание Nominatim как площадка события (чистая функция, юнит dot-dl-geo-venue-check). */
export function geoHitIsVenue(hit, query) {
  if (!hit) return false;
  const cat = String(hit.category || hit.class || '').toLowerCase();
  if (GEO_REJECT_CATEGORY.has(cat)) return false;
  const words = geoNoDiacritics(hit.display_name || hit.name || '').split(/[^a-z0-9]+/).filter(Boolean);
  const toks = geoNameTokens(query);
  if (!toks.length) return true; // судить нечем — доверяем геокодеру
  // сколько раз слово встречается в запросе — столько же (до 2) должно быть в названии точки:
  // «Piano Piano» не примет POI «Uri Piano» (там piano один раз)
  const needById = new Map();
  for (const t of toks) {
    const n = toks.filter((x) => x === t).length;
    needById.set(t, Math.min(2, n));
  }
  for (const [t, need] of needById) {
    const have = words.filter((w) => w === t || w.startsWith(t)).length;
    if (have >= need) return true;
  }
  return false;
}

/** Координаты площадки: Nominatim по адресу/названию, только рядом с Данангом. */
async function geocodePlace(name, address) {
  const queries = [];
  const parts = [
    [name, address].filter(Boolean).join(', '),
    address,
    name,
  ].filter((q) => q && q.length >= 4);
  for (const q of [...new Set(parts)]) queries.push(q);
  for (const q of queries.slice(0, 2)) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=vn&q=${encodeURIComponent(q)}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url, { headers: { 'User-Agent': GEO_UA, 'Accept-Language': 'en' }, signal: ctrl.signal });
        if (!res.ok) continue;
        const arr = await res.json();
        const hit = Array.isArray(arr) ? arr[0] : null;
        if (!hit) continue;
        const lat = Number(hit.lat);
        const lng = Number(hit.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        // только окрестности Дананга (иначе — мусор геокодера)
        if (Math.abs(lat - CITY_CENTER.lat) > 0.8 || Math.abs(lng - CITY_CENTER.lng) > 0.8) continue;
        if (!geoHitIsVenue(hit, q)) continue; // дорога/граница/центроид города или чужой POI — не площадка
        return { lat, lng };
      } finally {
        clearTimeout(timer);
      }
    } catch (e) { /* следующий запрос */ }
    await new Promise((r) => setTimeout(r, 1100)); // лимит Nominatim ~1 запрос/сек
  }
  return null;
}

// ===== Дубли: ключ title|start_date + множество уже собранных страниц =====
async function existingKeys() {
  const rows = await selectAll(db, 'events', 'id, title, title_ru, title_en, start_date, website, status');
  const seen = new Set();
  const sites = new Set();
  for (const r of rows) {
    const date = String(r.start_date || '').slice(0, 10);
    for (const t of [r.title, r.title_ru, r.title_en]) {
      if (t) seen.add(`${String(t).trim().toLowerCase()}|${date}`);
    }
    if (r.website && (r.status === 'active' || r.status === 'moderation')) sites.add(String(r.website).trim());
  }
  return { seen, sites, total: rows.length };
}

/** Список страниц событий, опубликованных за последние LIST_DAYS_BACK дней. */
async function listEventPages(since) {
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const url = `${BASE}/wp-json/wp/v2/mec-events?per_page=100&page=${page}&after=${since}T00:00:00&_fields=id,link,date`;
    const txt = await fetchText(url, 30000);
    if (!txt) break;
    let arr;
    try { arr = JSON.parse(txt); } catch { break; }
    if (!Array.isArray(arr) || !arr.length) break;
    for (const e of arr) if (e && e.link) out.push({ id: e.id, link: e.link, date: e.date });
    if (arr.length < 100) break;
  }
  return out;
}

async function main() {
  const started = Date.now();
  const today = todayVn();
  const horizon = addDays(today, DAYS_AHEAD);
  const since = addDays(today, -LIST_DAYS_BACK);
  const { seen, sites, total } = await existingKeys();
  console.log(`Danang Leisure: существующих страниц в базе ${sites.size} (строк ${total})`);

  const pages = await listEventPages(since);
  console.log(`  страниц событий с ${since}: ${pages.length}`);
  if (!pages.length) { console.log('Готово: добавлено 0 (список пуст)'); return; }

  let inserted = 0, updated = 0, skipped = 0, past = 0, hoiAn = 0, scanned = 0, noDate = 0, errorList = 0, centerPin = 0;
  let lastYield = 0;
  for (const p of pages) {
    if (scanned >= PAGES_MAX) break;
    if (scanned - lastYield >= 60) { console.log('  обрыв: 60 страниц подряд без добавлений'); break; }
    scanned++;
    const url = p.link;
    const pageUrl = url.replace(/\/$/, '');
    const html = await fetchText(url);
    if (!html) { errorList++; continue; }
    const ev = parseEventLd(html);
    if (!ev) { noDate++; continue; }
    const start = splitLocal(ev.startDate);
    if (!start) { noDate++; continue; }
    if (start.date < today) { past++; continue; }
    if (start.date > horizon) { past++; continue; }

    const title = cleanCardText(decodeEntities(String(ev.name || ''))).slice(0, 200);
    if (!title) continue;

    const place = ldPlace(ev);
    const ldDesc = ev.description ? cleanCardText(stripInvisible(String(ev.description))).slice(0, 3000) : null;
    const pageDesc = ldDesc && ldDesc.length >= 60 ? null : pageDescription(html);
    const desc = (ldDesc && ldDesc.length >= 60 ? ldDesc : pageDesc) || '';

    const addressText = [place.addr, place.name].filter(Boolean).map((s) => decodeEntities(String(s))).join(', ');
    if (isHoiAn(place.name, place.addr, title)) { hoiAn++; continue; }

    const key = `${title.toLowerCase()}|${start.date}`;
    if (seen.has(key)) { skipped++; continue; }
    if (sites.has(pageUrl) || sites.has(`${pageUrl}/`)) { skipped++; continue; }

    const startTime = cleanStartTime(start.time);
    const endRaw = splitLocal(ev.endDate);
    let endDate = null, endTime = null;
    if (endRaw) {
      const span = diffDays(start.date, endRaw.date);
      if (span >= 0 && span <= 30) { endDate = endRaw.date; endTime = endRaw.time; }
    }
    const price = ldPrice(ev);
    const photo = ldImage(ev, html);
    const geo = addressText ? await geocodePlace(place.name, place.addr) : null;
    const pin = geo || CITY_CENTER;
    if (!geo) centerPin++;

    const row = {
      title,
      title_en: title,
      title_ru: null,
      description: desc || `Venue: ${place.name || CITY}. Address: ${addressText || CITY}.`,
      description_ru: null,
      source_lang: 'en',
      language: 'en',
      start_date: start.date,
      end_date: endDate,
      start_time: startTime,
      end_time: cleanEndTime({ start_date: start.date, start_time: startTime, end_date: endDate, end_time: endTime }),
      city: CITY,
      address: addressText || null,
      lat: pin.lat,
      lng: pin.lng,
      category_id: pickCategory(`${title} ${desc}`),
      website: pageUrl,
      contact: null,
      photos: photo ? cleanPhotoList([photo]) : null,
      price: price.price,
      currency: price.currency || 'VND',
      donation: false,
      is_international: false,
      recurrence: null,
      status: 'moderation',
      source_type: 'collector',
    };

    if (!DRY_RUN) {
      // страница могла быть собрана ранее с прошедшей датой — обновляем ту же строку
      const prev = sites.has(pageUrl) || sites.has(`${pageUrl}/`);
      if (prev) { skipped++; continue; }
      const { error } = await db.from('events').insert(row);
      if (error) {
        console.error(`  Ошибка вставки «${title.slice(0, 40)}»: ${error.message}`);
        errorList++;
        continue;
      }
    }
    inserted++;
    lastYield = scanned;
    seen.add(key);
    sites.add(pageUrl);
    console.log(`  ${DRY_RUN ? '[dry] +' : '+'} ${title.slice(0, 50)} (${CITY}, ${start.date} ${startTime || ''}) [${row.category_id}]${geo ? '' : ' (центр)'}`);
  }

  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(`Готово: добавлено ${inserted}, пропущено дублей ${skipped}, страниц прочитано ${scanned}, прошедших ${past}, Хойан ${hoiAn}, без даты ${noDate}, ошибок ${errorList}, пин на центре (фолбэк) ${centerPin} (${mins} мин)`);
}

const isDirectRun = /collect-danangleisure\.mjs$/.test((process.argv[1] || '').replace(/\\/g, '/'));
if (isDirectRun && !process.env.COLLECT_DL_NO_RUN) {
  main().catch((e) => {
    if (isQuotaError(e)) quotaSkip();
    console.error('Критическая ошибка:', e.message);
    process.exit(1);
  });
}
