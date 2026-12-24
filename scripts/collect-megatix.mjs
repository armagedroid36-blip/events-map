// Сборщик событий Бали: Megatix (megatix.co.id) → база Supabase (статус «на модерации»).
//
// Почему этот источник: лента Балифорума не покрывает Керобокан, Улувату, Нуса-Дуа,
// Джимбаран, Санур (проверено запусками 931/933/934). Megatix — билетная платформа
// балийских клубов/студий: sitemap отдаёт ~833 URL /events/, страница события несёт
// ровно один JSON-LD `Event` с localTime (+08:00), площадкой, streetAddress и
// addressLocality. Координат в разметке НЕТ ⇒ пин берётся из центра района
// (scripts/bali-districts.mjs), а не выдумывается.
//
// Питфолы источника (замеры 934/935):
//  1) endDate у серии/регулярного события — окно серии, а не событие
//     (Bali Pub Crawl 17.11.2026→31.12.2027, DISSOLVE →28.09.2030). При разнице
//     больше суток end_date сводим к start_date (класс тур-интервала cyprus.bz).
//  2) в sitemap лежат устаревшие страницы (savaya: start=end 2024) ⇒ фильтр будущего.
//  3) листинги (/events, /bali) рендерятся JS — обход только через sitemap.
//
// Переменные окружения: SUPABASE_URL (или VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE.
// DRY_RUN=1 — печать без вставки. ONLY_LIMIT=N — сколько страниц максимум разобрать.
import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
import { createClient } from '@supabase/supabase-js';
import { extractCategory } from './category-llm.mjs';
import { selectAll } from './db-rows.mjs';
import { districtForBali, districtCenter, OUT_OF_BALI } from './bali-districts.mjs';
import { cardAddressBali } from './bali-address.mjs';
import { cleanCurrency } from './currency.mjs';
import { cleanStartTime } from './start-time-stub.mjs';
import { cleanEndTime } from './end-time-guard.mjs';
import { stripInvisible, cleanCardText } from './text-safe.mjs';
import { megatixPinForAddress } from './megatix-venue-pins.mjs';
import { cleanPhotoList } from './event-photo.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const BASE = 'https://megatix.co.id';
const SITEMAP = `${BASE}/sitemap.xml`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

const MAX_EVENTS = Number(process.env.MAX_EVENTS || 40); // новых карточек за прогон
// Сколько уже собранных страниц за прогон перечитывать на «уехавшую» дату (роллинг-серия).
const MAX_RESCANS = Number(process.env.MEGATIX_MAX_RESCANS || 40);

const BUDGET_MIN = Number(process.env.MEGATIX_BUDGET_MIN || 8); // бюджет времени источника
const PAGES_MAX = Number(process.env.ONLY_LIMIT || 150); // предохранитель: страниц за прогон
const ZERO_YIELD_STOP = Number(process.env.MEGATIX_ZERO_YIELD || 60); // страниц подряд без добавлений
const DAYS_AHEAD = Number(process.env.DAYS_AHEAD || 120);
const DRY_RUN = process.env.DRY_RUN === '1';

// ===== Категории: по названию, без LLM (источник не даёт типов) =====
const CAT_RULES = [
  [/pub crawl|party|night ?club|club night|rave|halloween|techno|house music|dj|free entry|entry/i, 'party'],
  [/concert|live music|orchestra|piano|jazz|band|gig|symphon/i, 'concert'],
  [/exhib|gallery|art\b|museum|paint|craft|pottery/i, 'exhibition'],
  [/brunch|dinner|food|wine|tasting|bbq|cooking/i, 'food'],
  [/workshop|retreat|conference|summit|seminar|training|course|masterclass/i, 'conference'],
  // 1616: «yoga|meditat|breath|sound healing|…» уходило в 'lecture' (лекции) — 48 свежих
  // карточек Megatix стояли в фильтре «Лекции» (йога, саунд-хилинг, ретриты). Категория
  // «Йога и здоровье» = wellness; лекция — только для того, что LLM-судья не разобрал.
  [/yoga|meditat|breath|sound healing|sound bath|ecstatic|wellness|spa|pilates|kirtan/i, 'wellness'],
  [/class|run|race|marathon|surf|fitness|tennis|football|padel|crossfit|swim/i, 'sport'],
  [/market|festival|fair|bazaar|carnival/i, 'festival'],
  [/\bquiz\b|trivia|game|board game|bingo|karaoke/i, 'games'],
  [/kids|children|family|daycare/i, 'festival'],
];

/** HTML-сущности в JSON-LD (`&amp;`, `&#39;`, `&quot;`) — норма у части страниц Megatix:
 *  прогон 43893899929 принёс «Creative Pottery &amp; Drawing Experience». Декодируем в точке
 *  чтения, иначе такие названия попадают на карту и в ключ дублей как есть. */
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Коммерческое предложение, а не событие: распродажи, пакеты услуг, прокат, промо-акции.
 *  Прогон 17.11: в базе 9 таких карточек Megatix — 7 висят в очереди модерации («Promo 8.8»,
 *  «Pay Day Sale», «Ride and Rental Packages»), 2 уже ЖИВЫЕ на карте («All Game Package»,
 *  «Kids Day Promo»), т.е. один класс собирался то в очередь, то на витрину. Такие страницы
 *  не являются событиями и в базу не идут вовсе. */
export function isCommercialOffer(title) {
  // Класс «билет-абонемент вместо события» (962): «10-VISIT PASS», «Trial Pass», «Standard Hour»
  // фильтр 960 не ловил, и такие страницы уходили на карту живыми. «Happy Hour at ORYn»
  // при этом законное событие — поэтому «hour» сам по себе не стоп-слово, только «standard hour».
  // 964: слово «deal» тоже цена-оффер, а не событие («Halloween Family Deal» в Zone Out Bali жил на
  // карте рядом с уже снятыми All Game Package / Kids Day Promo; «November Deal 2026» висел в очереди).
  // 965: страница-награда «Claim Your Free Cocktail at Kuta Social Club» — промо-окно 18.11→31.12
  // (LD: endDate 2026-12-31, price 0, описания нет), а отсечка endDate-окна делала из него «событие 18.11».
  // Берём только «claim your»: «FREE ENTRY 11PM-1AM» у Red Ruby — настоящее клубное событие, слово free не стоп.
  // 988: «SOL Studio Drop-in Ticket» (megatix) стояла ЖИВОЙ карточкой на 19.11, а страница — товар
  // «Event Tickets, Tickets» без startDate: дату подставлял сам прогон, и каждая волна рожала новую копию
  // (в базе уже две строки одного url: 17.11 и 19.11). Слово «ticket» — цена входа, а не событие.
  return /\b(promo|promotion|sale|deals?|pay\s*day|discount|voucher|gift\s*card|membership|packages?|rentals?|unlimited\s+\d+\s+hours?|pass(es)?|tickets?|abonnement|abonement|subscription|standard\s+hour|claim\s+your)\b/i.test(String(title || ''));
}

/** Товар-бронь (лежак/беседка/столик), а не событие: страница продаёт место на ЛЮБУЮ дату.
 *  Класс 1761 (закрытие 1757): megatix.co.id/events/ku-de-ta-daybed — JSON-LD name = location.name =
 *  «Ku De Ta», startDate 24.12.2026 → endDate 01.01.2028 (скользящее окно), текста на странице НЕТ.
 *  В базе такая бронь приходила 4-й раз (63e80f9a, 66ec3fd, 263cd2c4, 90df98fe), каждая волна
 *  рожала новую карточку в очереди модерации. Признаки: описания нет (ни в JSON-LD, ни на странице),
 *  и либо (название совпадает с площадкой + окно endDate > 60 дней), либо слово-бронь в слаге. */
export function isBookingProduct({ title, startDate, endDate, venueName, hasDescription, url }) {
  const slugWord = /\b(day\s?bed|daybed|sun\s?bed|sunbed|lounger|day\s?pass)\b/i
    .test(String(url || '').replace(/[-_/]+/g, ' '));
  if (slugWord) return true; // слово-бронь в слаге — бронь независимо от текста
  if (hasDescription) return false;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-zа-яё0-9]+/gi, ' ').trim();
  const t = norm(title);
  const v = norm(venueName);
  const span = startDate && endDate ? diffDays(startDate, endDate) : null;
  return Boolean(t && v && t === v && span !== null && span > 60);
}

export function pickCategory(title) {
  const t = String(title || '');
  for (const [re, id] of CAT_RULES) if (re.test(t)) return id;
  // 1616: пустое совпадение больше НЕ равно «лекция»: судья категорий (category-llm)
  // решает по названию, и только его отказ даёт фолбэк 'lecture'.
  return null;
}

export async function resolveCategory(title, desc) {
  const byRule = pickCategory(title);
  if (byRule) return byRule;
  const llm = await extractCategory(`${title || ''}. ${desc || ''}`, 'Бали');
  return llm || 'lecture';
}

// ===== Утилиты =====
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function todayLocalBali() {
  // Дата по Бали (UTC+8) — источник даёт локальное время, сравнивать надо с ним.
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  const ms = new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

async function fetchText(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en,ru;q=0.8' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const text = await res.text(); // дочитываем тело: необорванный поток (класс шага 22)
    return text;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Все <loc> из sitemap → только страницы событий. */
function sitemapEventUrls(xml) {
  const urls = [];
  const re = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const u = m[1].trim();
    if (!/\/events\/[^/?#]+/i.test(u)) continue;
    if (/\/events\/?$/i.test(u)) continue; // листинг
    urls.push(u.replace(/&amp;/g, '&'));
  }
  return [...new Set(urls)];
}

/** Достать из HTML JSON-LD объект события. */
function parseEventLd(html) {
  const blocks = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) blocks.push(m[1]);
  const stack = [];
  for (const raw of blocks) {
    let data;
    try { data = JSON.parse(raw.trim()); } catch { continue; }
    stack.push(data);
  }
  const out = [];
  while (stack.length) {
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
 * Описание события с HTML-страницы Мегатикса: блок `div.event-description`.
 * JSON-LD описания почти не несёт (у 149 живых карточек пусто), а без текста судья
 * автопроверки видит «название = имя площадки» и ставит unclear (класс 1754).
 * Плейсхолдер редактора («Silakan masukkan deskripsi…») описанием не считается.
 */
export function pageDescription(html) {
  const s = String(html || '');
  const m = s.match(/<div[^>]*class="[^"]*event-description[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<\/div>|<div|<section)/);
  if (!m) return null;
  const text = cleanCardText(
    decodeEntities(
      m[1]
        .replace(/<\/(?:p|h[1-6]|li|div)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' '),
    ),
  );
  if (!text || text.length < 30) return null;
  if (/silakan masukkan deskripsi|masukkan deskripsi di sini|lorem ipsum/i.test(text)) return null;
  return text.slice(0, 3000);
}

/** «2026-11-17T19:00:00+08:00» → { date, time } (локальная дата/время как в источнике). */
function splitLocal(iso) {
  const s = String(iso || '');
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const time = `${m[2]}:${m[3]}`;
  return { date: m[1], time: time === '00:00' ? null : time };
}

function ldPlace(ev) {
  const loc = ev.location;
  const place = Array.isArray(loc) ? loc[0] : loc;
  if (!place) return { name: null, street: null, locality: null };
  const addr = place.address || {};
  return {
    name: typeof place.name === 'string' ? place.name : null,
    street: typeof addr === 'object' ? (addr.streetAddress || null) : (typeof addr === 'string' ? addr : null),
    locality: typeof addr === 'object' ? (addr.addressLocality || null) : null,
  };
}

function ldImage(ev) {
  const img = ev.image;
  const first = Array.isArray(img) ? img[0] : img;
  if (!first) return null;
  if (typeof first === 'string') return first;
  if (typeof first === 'object' && first.url) return String(first.url);
  return null;
}

function ldPrice(ev) {
  const offers = Array.isArray(ev.offers) ? ev.offers[0] : ev.offers;
  if (!offers) return { price: null, currency: null };
  const p = offers.price != null ? Number(offers.price) : (offers.lowPrice != null ? Number(offers.lowPrice) : null);
  return {
    price: Number.isFinite(p) ? p : null,
    currency: cleanCurrency(offers.priceCurrency || null),
  };
}

// ===== Дубли: ключ title|start_date + множество уже собранных страниц =====
// Мегатикс моделирует роллинг-серию одной страницей: JSON-LD отдаёт БЛИЖАЙШИЙ сеанс и после
// прошедшего уезжает вперёд (проверено 19.11.2026: 13 из 24 живых карточек стояли на дате
// сбора 19.11, а страница уже показывала 20.11 / 23.11 / 26.11 / 03.12; у vinyasa-flow-ricardo
// и meditation-sound-healing-lala та же страница даёт одну дату 26.11 с тем же временем).
// Поэтому прошедшую карточку того же URL надо НЕ пропускать навсегда, а обновлять на новую дату.
async function existingKeys() {
  // Все статусы: архивированная копия (reject/duplicate) не должна вставляться
  // заново со следующего прогона — страница мегатикса живёт в sitemap годами,
  // и без архивных ключей дубль возвращается на карту через один сбор (кейс
  // Ocean Odyssey: архив 1063 -> повторная вставка 25.11). Тот же приём в collect-bali.
  const rows = await selectAll(db, 'events', 'id, title, title_ru, title_en, start_date, website, status');
  const seen = new Set();
  const sites = new Set();
  const siteRows = new Map(); // url -> { id, start_date } живой карточки этой страницы
  for (const r of rows) {
    const date = String(r.start_date || '').slice(0, 10);
    for (const t of [r.title, r.title_ru, r.title_en]) {
      if (t) seen.add(`${String(t).trim().toLowerCase()}|${date}`);
    }
    if (r.website && (r.status === 'active' || r.status === 'moderation')) {
      const u = String(r.website).trim();
      sites.add(u);
      siteRows.set(u, { id: r.id, start_date: date });
    }
  }
  return { seen, sites, siteRows, total: rows.length };
}

// Решение по странице, у которой карточка уже есть. Чистая функция — юнит
// dot-megatix-rollover-check.mjs. 'new' — страницы в базе нет; 'skip' — трогать нечего;
// 'update' — карточка протухла, а страница уже показывает будущий сеанс.
export function siteAction({ existing, pageDate, today, horizon }) {
  if (!existing) return 'new';
  const was = String(existing.start_date || '');
  if (!was) return 'skip';
  if (was > today) return 'skip'; // актуальная карточка (дата в будущем) — страницу не читаем вовсе
  if (!pageDate) return 'skip';
  if (pageDate < today) return 'skip'; // и страница устарела (серия закончилась)
  if (pageDate > horizon) return 'skip';
  if (pageDate === was) return 'skip';
  return 'update';
}

// Порядок обхода sitemap: страницы, чья карточка ПРОТУХЛА (start_date ≤ сегодня), идут
// первыми. Без этого бюджет перечитываний (MAX_RESCANS) расходовался в порядке sitemap и
// 4 роллинг-серии (vinyasa-flow, meditation-sound-healing, shadow-of-addiction, the-lumen-club)
// не получали его никогда — класс 1003. Чистая функция — юнит dot-megatix-rollover-check.mjs.
export function prioritizePages(urls, siteRows, today) {
  const list = urls.map((u) => String(u).trim()).filter(Boolean);
  const stale = [];
  const fresh = [];
  for (const u of list) {
    const row = siteRows && siteRows.get ? siteRows.get(u) : null;
    const was = row ? String(row.start_date || '') : '';
    if (row && was && was <= today) stale.push(u);
    else fresh.push(u);
  }
  return { stale, fresh, order: [...stale, ...fresh] };
}


async function main() {
  const started = Date.now();
  const deadline = started + BUDGET_MIN * 60 * 1000;
  console.log(`Собираю: Megatix (sitemap ${BASE}/sitemap.xml, бюджет ${BUDGET_MIN} мин, лимит ${MAX_EVENTS})`);

  const { seen, sites, siteRows, total } = await existingKeys();
  console.log(`Ключи дублей: ${seen.size}, страниц уже собрано: ${sites.size} (живых строк ${total})`);

  const xml = await fetchText(SITEMAP);
  if (!xml) throw new Error('sitemap недоступен');
  const urls = sitemapEventUrls(xml);
  const order = prioritizePages(urls, siteRows, todayLocalBali());
  console.log(`Страниц событий в sitemap: ${urls.length} (протухших карточек ${order.stale.length} — они первыми)`);
  const today = todayLocalBali();
  const horizon = addDays(today, DAYS_AHEAD);
  let inserted = 0;
  let skipped = 0;
  let scanned = 0;
  let past = 0;
  let rescanned = 0;
  let updated = 0;
  let noDistrict = 0;
  let venuePinned = 0;
  let offers = 0;
  let lastYield = 0;

  for (const url of order.order) {
    if (inserted >= MAX_EVENTS) { console.log(`[лимит] ${MAX_EVENTS} новых — стоп`); break; }
    if (scanned >= PAGES_MAX) { console.log(`[лимит] ${PAGES_MAX} страниц — стоп`); break; }
    if (Date.now() > deadline) { console.log('[дедлайн] бюджет времени источника исчерпан'); break; }
    if (scanned - lastYield >= ZERO_YIELD_STOP) { console.log(`[обрыв] ${ZERO_YIELD_STOP} страниц подряд без добавлений`); break; }
    const pageUrl = url.trim();
    const existing = siteRows.get(pageUrl);
    // Собранную страницу пропускаем БЕЗ чтения, пока её карточка актуальна; протухшую —
    // перечитываем, чтобы поймать новый сеанс роллинг-серии (MAX_RESCANS за прогон).
    if (existing && String(existing.start_date || '') > today) { skipped++; continue; }
    if (existing && rescanned >= MAX_RESCANS) { skipped++; continue; }

    const html = await fetchText(pageUrl);
    if (!html) { scanned++; continue; }
    const ev = parseEventLd(html);
    if (!ev) { scanned++; continue; }

    const start = splitLocal(ev.startDate);
    if (!start) { scanned++; continue; }
    if (start.date < today) { past++; scanned++; continue; } // устаревшая страница в sitemap
    if (start.date > horizon) { scanned++; continue; }
    if (existing) rescanned++; // бюджет перечитываний уже собранных страниц
    const action = siteAction({ existing, pageDate: start.date, today, horizon });
    if (action === 'skip') { skipped++; scanned++; continue; }

    // Заголовок и описание — через общий cleanCardText: HTML-сущности, невидимый
    // мусор и ДВОЙНЫЕ ПРОБЕЛЫ не должны доезжать до карты (класс 1113: «Pangolin
    // Creative Workshop:  Plaster…» печаталось с двумя пробелами).
    const title = cleanCardText(String(ev.name || '')).slice(0, 200);
    if (!title) { scanned++; continue; }

    const key = `${title.toLowerCase()}|${start.date}`;
    if (seen.has(key)) { skipped++; scanned++; continue; }
    if (isCommercialOffer(title)) { offers++; scanned++; continue; }

    const place = ldPlace(ev);
    // Поля адреса тоже несут HTML-сущности («Samadi Yoga &amp; Wellness Center»): без декода
    // они уезжают в `events.address` и печатаются на карточке (класс 938, но по адресу).
    const addressText = [place.street, place.locality, place.name]
      .filter(Boolean)
      .map((s) => decodeEntities(String(s)))
      .join(', ');
    // Товар-бронь (лежак Ku De Ta) — не событие, в базу не идёт (класс 1761, см. isBookingProduct).
    const pageDesc = pageDescription(html);
    const ldDesc = ev.description ? cleanCardText(String(ev.description)).slice(0, 3000) : null;
    const ldEnd = splitLocal(ev.endDate);
    if (isBookingProduct({
      title,
      startDate: start.date,
      endDate: ldEnd ? ldEnd.date : null,
      venueName: place.name,
      hasDescription: Boolean(pageDesc) || Boolean(ldDesc && ldDesc.length >= 30),
      url: pageUrl,
    })) {
      offers++;
      scanned++;
      continue;
    }
    const district = districtForBali(addressText, null);
    if (OUT_OF_BALI.has(district)) { scanned++; continue; }
    // Район не распознан ⇒ пин упал бы на центр ОСТРОВА (до 40 км мимо). Такую
    // карточку не берём: пин обязан называть район (правило 935/931).
    if (String(district || '').toLowerCase() === 'bali') {
      noDistrict++;
      scanned++;
      continue;
    }
    const cityLabel = `${district}, Bali`;
    // Гео в JSON-LD нет, поэтому по умолчанию пин — центр района (все события квартала в одной
    // точке). Проверенные пины площадок (геокодинг 941) лежат в словаре: сначала он, потом центр.
    const knownPin = megatixPinForAddress(addressText || place.name || '');
    if (knownPin) venuePinned++;
    const center = knownPin || districtCenter(district);

    // endDate = окно серии у большинства записей: интервал оставляем только на 1 день.
    const endRaw = splitLocal(ev.endDate);
    let endDate = null;
    let endTime = null;
    if (endRaw) {
      const span = diffDays(start.date, endRaw.date);
      if (span >= 0 && span <= 1) { endDate = endRaw.date; endTime = endRaw.time; }
    }
    const startTime = cleanStartTime(start.time);
    const price = ldPrice(ev);
    const photo = ldImage(ev);
    const desc = ldDesc;
    // JSON-LD описания не несёт — берём текст со страницы (div.event-description), страница уже скачана.
    const descPage = desc && desc.length >= 30 ? null : pageDesc;
    // Своё описание Мегатикс почти никогда не отдаёт (у 149 живых карточек текст пустой), но в
    // JSON-LD есть площадка, адрес, организатор и время. Собираем из них служебную строку —
    // это НЕ выдумка (все поля со страницы источника), но она даёт судье и читателю контекст:
    // без неё карточка с названием-брендом («KYO», «WDNSD») не говорит ничего.
    const descFromFields = (() => {
      const bits = [];
      const vname = place.name ? decodeEntities(String(place.name)) : null;
      if (vname) bits.push(`Venue: ${vname}`);
      const addrParts = [place.street, place.locality].filter(Boolean).map((s) => decodeEntities(String(s)));
      const addrClean = [...new Set(addrParts)].filter((s) => s.toLowerCase() !== String(vname || '').toLowerCase()).join(', ');
      if (addrClean) bits.push(`Address: ${addrClean}`);
      const org = ev.organizer && (ev.organizer.name || (Array.isArray(ev.organizer) && ev.organizer[0] && ev.organizer[0].name));
      const orgName = org ? decodeEntities(String(org)) : null;
      if (orgName && orgName.toLowerCase() !== String(vname || '').toLowerCase()) bits.push(`Organizer: ${orgName}`);
      if (startTime) bits.push(`Start: ${String(startTime).slice(0, 5)}`);
      return bits.join('. ');
    })();

    const row = {
      title,
      title_en: title,
      title_ru: null,
      // Мегатикс описания не отдаёт, а колонка events.description — NOT NULL:
      // с null вставка падала на КАЖДОЙ карточке (прогон 43882819683: 36 отказов, «добавлено 0»).
      description: (desc && desc.length >= 30 ? desc : descPage) || descFromFields,

      description_ru: null,
      source_lang: 'en',
      language: 'en',
      start_date: start.date,
      end_date: endDate,
      start_time: startTime,
      end_time: cleanEndTime({ start_date: start.date, start_time: startTime, end_date: endDate, end_time: endTime }),
      city: cityLabel,
      address: cardAddressBali(addressText || place.name || null, cityLabel),
      lat: center.lat,
      lng: center.lng,
      category_id: await resolveCategory(title, (desc && desc.length >= 30 ? desc : descPage) || descFromFields),
      website: pageUrl,
      contact: null,
      photos: photo ? cleanPhotoList([photo]) : null,
      price: price.price,
      currency: price.currency,
      donation: false,
      is_international: false,
      recurrence: null,
      status: 'moderation',
      source_type: 'collector',
    };

    // Роллинг-серия: карточка протухла, страница показывает новый сеанс — обновляем ту же строку
    // (не вставляем вторую: иначе каждые 12 ч на карте появлялся бы новый дубль одного события).
    if (action === 'update') {
      if (!DRY_RUN) {
        const patch = {
          start_date: row.start_date,
          end_date: row.end_date,
          start_time: row.start_time,
          end_time: row.end_time,
        };
        const { error } = await db.from('events').update(patch).eq('id', existing.id);
        if (error) {
          console.error(`  Ошибка обновления «${title.slice(0, 40)}»: ${error.message}`);
          scanned++;
          continue;
        }
      }
      updated++;
      lastYield = scanned;
      siteRows.set(pageUrl, { id: existing.id, start_date: row.start_date });
      seen.add(key);
      console.log(`  ${DRY_RUN ? '[dry] ' : ''}↻ ${title.slice(0, 45)} (${existing.start_date} → ${row.start_date} ${row.start_time || ''})`);
      continue;
    }

    if (!DRY_RUN) {
      const { error } = await db.from('events').insert(row);
      if (error) {
        console.error(`  Ошибка вставки «${title.slice(0, 40)}»: ${error.message}`);
        scanned++;
        continue;
      }
    }
    inserted++;
    lastYield = scanned;
    seen.add(key);
    sites.add(pageUrl);
    console.log(`  ${DRY_RUN ? '[dry] +' : '+'} ${title.slice(0, 50)} (${row.city}, ${row.start_date} ${row.start_time || ''}) [${row.category_id}]`);
  }

  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(`Готово: добавлено ${inserted}, обновлено ${updated}, пропущено дублей ${skipped}, страниц прочитано ${scanned}, прошедших ${past}, без района ${noDistrict}, не-события ${offers}, пин по площадке ${venuePinned} (${mins} мин)`);
}

const isDirectRun = /collect-megatix\.mjs$/.test((process.argv[1] || '').replace(/\\/g, '/'));
if (isDirectRun && !process.env.COLLECT_MEGATIX_NO_RUN) {
  main().catch((e) => {
    if (isQuotaError(e)) quotaSkip();
    console.error('Критическая ошибка:', e.message);
    process.exit(1);
  });
}
