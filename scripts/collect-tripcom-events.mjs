// Сборщик событий Вьетнама: Trip.com Event Collections (Дананг, Нячанг) → база Supabase.
//
// Почему этот источник: у Вьетнама почти вся афиша живёт в Telegram-каналах (collect-tg.mjs)
// и на сайте Danang Leisure (collect-danangleisure.mjs). Trip.com отдаёт городские
// подборки событий (концерты, фестивали, спорт, выставки) готовым JSON-LD `ItemList` с
// `Event` внутри: name, startDate, endDate, location.address, url, image — без JS-рендера.
//
// Что берём: только страницы подборок (COLLECTIONS), по одной на город. В подборке 10
// карточек; пагинации в HTML нет (дозагрузка JS) — 10 свежих событий на город за прогон,
// но следующие прогоны добирают новые карточки: список обновляется у источника.
//
// Питфолы (замер 29.12.2026):
//  - страница события trip.com НЕ несёт описания и координат (только название, дата,
//    площадка и адрес) ⇒ description собираем из полей (Venue/Address), а пин —
//    Nominatim по адресу/названию площадки (только рядом с городом), иначе центр города;
//  - в подборке Дананга есть карточки Хойана («Hoi An ...») — Хойана на сайте нет
//    ⇒ такие пропускаем (как в collect-danangleisure.mjs);
//  - встречаются многодневные (startDate ≠ endDate) и «долгие» экспозиции — берём
//    интервал до 30 дней; у событий, начавшихся в прошлом (но ещё идёт) — пропуск;
//  - одни и те же концерты приходят и из Telegram (RU-название): дубль ловим по
//    СОВПАДЕНИЮ ДАТЫ + ПЛОЩАДКИ (общий токен адреса/названия площадки), а не по названию
//    (RU vs EN не совпадут), плюс по website и ключу title|start_date.
//
// Переменные окружения: SUPABASE_URL (или VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE.
// DRY_RUN=1 — печать без вставки.
import { isQuotaError, quotaSkip } from './lib/quota.mjs';
import { createClient } from '@supabase/supabase-js';
import { selectAll } from './db-rows.mjs';
import { cleanCardText, stripInvisible } from './text-safe.mjs';
import { cleanStartTime } from './start-time-stub.mjs';
import { cleanEndTime } from './end-time-guard.mjs';
import { cleanPhotoList } from './event-photo.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
const GEO_UA = 'hermes-dot-events/1.0 (mypins.site)';

const CITY_CENTERS = {
  'Нячанг': { lat: 12.2388, lng: 109.1967 },
  'Дананг': { lat: 16.058954, lng: 108.219484 },
};

const COLLECTIONS = [
  { city: 'Нячанг', url: 'https://www.trip.com/events/7860476-nha-trang-collection/' },
  { city: 'Дананг', url: 'https://www.trip.com/events/9157668-da-nang-collection/' },
];

const DAYS_AHEAD = Number(process.env.DAYS_AHEAD || 120);
const DRY_RUN = process.env.DRY_RUN === '1';

// ===== Категории по названию (источник типов в JSON-LD не даёт) =====
const CAT_RULES = [
  [/exhibition|art installation|photo ?/i, 'exhibition'],
  [/taekwondo|ironman|beach games|marathon|run\b|race|tournament|football|tennis|pickleball/i, 'sport'],
  [/music festival|countdown|festival/i, 'festival'],
  [/night ?club|hip-hop night|party|rave|techno/i, 'party'],
  [/concert|tour\b|live|show|piano|jazz|orchestra/i, 'concert'],
  [/theatre|theater|performance|circus|magic show/i, 'show'],
  [/workshop|class|lesson/i, 'workshop'],
  [/food|wine|tasting|brunch/i, 'food'],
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
    .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&#039;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    // у danangleisure в JSON-LD встречается percent-кодированный амперсанд (`Festive Dining %26 New`)
    .replace(/%26/g, '&').replace(/%27/g, "'").replace(/%22/g, '"');
}

function todayVn() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}
function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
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
      headers: { 'User-Agent': UA, 'Accept-Language': 'en,ru;q=0.8' },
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

/** Из HTML подборки — все JSON-LD блоки, внутри которых ItemList с Event-элементами. */
function parseCollection(html) {
  const blocks = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) blocks.push(m[1]);
  const out = [];
  for (const raw of blocks) {
    let data;
    try { data = JSON.parse(raw.trim()); } catch { continue; }
    const stack = [data];
    let guard = 0;
    while (stack.length && guard < 400) {
      guard++;
      const node = stack.shift();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      const t = node['@type'];
      const types = Array.isArray(t) ? t : [t];
      if (types.some((x) => String(x) === 'Event')) out.push(node);
      for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item']) {
        if (node[k]) stack.push(node[k]);
      }
    }
  }
  // один и тот же Event может встретиться в двух блоках — дедуп по url
  const seen = new Set();
  return out.filter((e) => {
    const u = String(e.url || '');
    if (!u || seen.has(u)) return false;
    seen.add(u);
    return true;
  });
}

function ldPlace(ev) {
  const loc = ev.location;
  const place = Array.isArray(loc) ? loc[0] : loc;
  if (!place) return { name: null, addr: null, locality: null };
  const a = place.address;
  const parts = a && typeof a === 'object'
    ? [a.streetAddress, a.addressLocality, a.addressRegion].filter(Boolean)
    : [];
  return {
    name: place.name || null,
    addr: typeof a === 'string' ? a : (parts.length ? parts.join(', ') : null),
    locality: a && typeof a === 'object' ? (a.addressLocality || null) : null,
  };
}

function ldImage(ev) {
  const img = ev.image;
  const first = Array.isArray(img) ? img[0] : img;
  if (typeof first === 'string') return first;
  if (first && typeof first === 'object' && first.url) return String(first.url);
  return null;
}

/** «2027-01-01» / «2026-12-31T20:00:00+07:00» → { date, time } (у trip.com — локальные даты). */
function splitLocal(iso) {
  const s = String(iso || '');
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return null;
  const time = m[2] ? `${m[2]}:${m[3]}` : null;
  return { date: m[1], time: time === '00:00' ? null : time };
}

/** Похоже ли на Хойан (на сайте города нет). */
function isHoiAn(...parts) {
  const s = parts.filter(Boolean).join(' ').toLowerCase();
  return /hoi ?an|hội ?an|hoian/.test(s);
}

/** Значимые токены площадки/адреса для сверки дублей (город/страна/типы — мимо). */
const VENUE_STOP = new Set(['nha', 'trang', 'danang', 'vietnam', 'viet', 'nam', 'khanh', 'hoa', 'province',
  'city', 'street', 'road', 'ward', 'district', 'park', 'area', 'venue', 'center', 'centre', 'hotel']);
function venueTokens(text) {
  return [...new Set(String(text || '').toLowerCase()
    .replace(/đ/g, 'd').replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter((w) => w.length >= 5 && !VENUE_STOP.has(w)))];
}

/** Координаты площадки: Nominatim (только рядом с городом), иначе центр города. */
async function geocodePlace(name, address, city) {
  const center = CITY_CENTERS[city];
  const queries = [[name, address].filter(Boolean).join(', '), address, name]
    .filter((q) => q && q.length >= 4);
  for (const q of [...new Set(queries)].slice(0, 2)) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=vn&q=${encodeURIComponent(q)}`;
        const res = await fetch(url, { headers: { 'User-Agent': GEO_UA, 'Accept-Language': 'en' }, signal: ctrl.signal });
        if (!res.ok) continue;
        const arr = await res.json();
        const hit = Array.isArray(arr) ? arr[0] : null;
        if (!hit) continue;
        const lat = Number(hit.lat), lng = Number(hit.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        if (Math.abs(lat - center.lat) > 0.8 || Math.abs(lng - center.lng) > 0.8) continue;
        return { lat, lng };
      } finally {
        clearTimeout(timer);
      }
    } catch (e) { /* следующий */ }
    await new Promise((r) => setTimeout(r, 1100));
  }
  return null;
}

// ===== Дубли =====
async function existingState() {
  const rows = await selectAll(db, 'events', 'id, title, title_ru, title_en, start_date, address, website, status, city');
  const seen = new Set();
  const sites = new Set();
  const byCityDate = new Map(); // `${city}|${date}` → [ { title, address } ]
  for (const r of rows) {
    const date = String(r.start_date || '').slice(0, 10);
    for (const t of [r.title, r.title_ru, r.title_en]) {
      if (t) seen.add(`${String(t).trim().toLowerCase()}|${date}`);
    }
    if (r.status === 'archived' || r.status === 'rejected') continue;
    if (r.website) sites.add(String(r.website).trim());
    const k = `${r.city}|${date}`;
    if (!byCityDate.has(k)) byCityDate.set(k, []);
    byCityDate.get(k).push({ title: r.title || '', address: r.address || '' });
  }
  return { seen, sites, byCityDate, total: rows.length };
}

/** Дубль уже собранной карточки того же города/даты по ПЛОЩАДКЕ (общий значимый токен). */
function sameVenueDupe(city, date, venue, byCityDate) {
  const toks = venueTokens(venue);
  if (!toks.length) return null;
  const list = byCityDate.get(`${city}|${date}`) || [];
  for (const row of list) {
    const addr = venueTokens(row.address).join(' ') + ' ' + venueTokens(row.title).join(' ');
    const hit = toks.find((t) => addr.includes(t));
    if (hit) return { hit, title: row.title };
  }
  return null;
}

async function main() {
  const started = Date.now();
  const today = todayVn();
  const horizon = addDays(today, DAYS_AHEAD);
  const { seen, sites, byCityDate, total } = await existingState();
  console.log(`Trip.com: существующих страниц в базе ${sites.size} (строк ${total})`);

  let inserted = 0, skipped = 0, past = 0, hoiAn = 0, scanned = 0, noDate = 0, errorList = 0;
  for (const col of COLLECTIONS) {
    const html = await fetchText(col.url);
    if (!html) { console.log(`  ${col.city}: страница подборки не открылась`); continue; }
    const evs = parseCollection(html);
    console.log(`  ${col.city}: событий в подборке ${evs.length}`);
    for (const ev of evs) {
      scanned++;
      const start = splitLocal(ev.startDate);
      if (!start) { noDate++; continue; }
      if (start.date < today) { past++; continue; }
      if (start.date > horizon) { past++; continue; }

      const place = ldPlace(ev);
      const rawName = decodeEntities(String(ev.name || ''));
      // «Nha Trang · 2027 NAVAI Concert | Lotus Arena» → название без города/площадки
      // Имя у trip.com бывает «<Город> | <Событие> | <Город/площадка>» (b4548fff: «Da Nang | 2027
      // <Xuan Gan Ket – Tet Se Chia> Concert | Da Nang»). Раньше брался первый сегмент и карточка
      // получала заголовок «Da Nang». Если первый сегмент — ТОЛЬКО имя города, берём средний.
      let title = rawName;
      const parts = rawName.split('|').map((s) => s.trim()).filter(Boolean);
      const CITY_ONLY = /^(?:Da Nang(?:, Vietnam)?|Danang|Nha Trang(?:, Vietnam)?|Hoi An(?:, Vietnam)?)$/i;
      if (parts.length >= 3 && CITY_ONLY.test(parts[0])) {
        title = parts[1];
        const venuePart = parts[parts.length - 1];
        if (venuePart && !CITY_ONLY.test(venuePart) && !place.name) place.name = venuePart;
      } else {
        const cut = title.indexOf('|');
        if (cut > 0) {
          const tail = title.slice(cut + 1).trim();
          title = title.slice(0, cut).trim();
          // «Da Nang, Vietnam · 2027 Da Nang Concert» — оставляем как есть
          if (tail && !place.name) place.name = tail;
        }
      }
      title = title.replace(/^(?:Da Nang, Vietnam|Da Nang|Danang|Nha Trang)\s*·\s*/i, '').trim();
      title = cleanCardText(stripInvisible(title)).slice(0, 200);
      if (!title) continue;
      if (isHoiAn(place.name, place.addr, rawName)) { hoiAn++; continue; }

      const pageUrl = String(ev.url || '').trim().split('?')[0];
      if (!pageUrl) continue;
      const key = `${title.toLowerCase()}|${start.date}`;
      if (seen.has(key) || sites.has(pageUrl)) { skipped++; continue; }
      const dupe = sameVenueDupe(col.city, start.date, `${place.name || ''} ${place.addr || ''} ${rawName}`, byCityDate);
      if (dupe) {
        console.log(`  пропуск (дубль площадки: ${dupe.hit} ↔ «${dupe.title.slice(0, 40)}»): ${title.slice(0, 45)}`);
        skipped++;
        continue;
      }

      const endRaw = splitLocal(ev.endDate);
      let endDate = null, endTime = null;
      if (endRaw) {
        const span = diffDays(start.date, endRaw.date);
        if (span >= 0 && span <= 30) { endDate = endRaw.date; endTime = endRaw.time; }
      }
      const startTime = cleanStartTime(start.time);
      const addressText = [place.addr, place.name].filter(Boolean).map((s) => decodeEntities(String(s))).join(', ') || null;
      const geo = addressText ? await geocodePlace(place.name, place.addr, col.city) : null;
      const pin = geo || CITY_CENTERS[col.city];
      const photo = ldImage(ev);
      const descBits = [];
      if (place.name) descBits.push(`Venue: ${place.name}`);
      if (place.addr) descBits.push(`Address: ${place.addr}`);
      descBits.push(`City: ${col.city}`);

      const row = {
        title,
        title_en: title,
        title_ru: null,
        description: descBits.join('. '),
        description_ru: null,
        source_lang: 'en',
        language: 'en',
        start_date: start.date,
        end_date: endDate,
        start_time: startTime,
        end_time: cleanEndTime({ start_date: start.date, start_time: startTime, end_date: endDate, end_time: endTime }),
        city: col.city,
        address: addressText,
        lat: pin.lat,
        lng: pin.lng,
        category_id: pickCategory(rawName),
        website: pageUrl,
        contact: null,
        photos: photo ? cleanPhotoList([photo]) : null,
        price: null,
        currency: null,
        donation: false,
        is_international: true,
        recurrence: null,
        status: 'moderation',
        source_type: 'collector',
      };

      if (!DRY_RUN) {
        const { error } = await db.from('events').insert(row);
        if (error) {
          console.error(`  Ошибка вставки «${title.slice(0, 40)}»: ${error.message}`);
          errorList++;
          continue;
        }
      }
      inserted++;
      seen.add(key);
      sites.add(pageUrl);
      if (!byCityDate.has(`${col.city}|${start.date}`)) byCityDate.set(`${col.city}|${start.date}`, []);
      byCityDate.get(`${col.city}|${start.date}`).push({ title, address: addressText || '' });
      console.log(`  ${DRY_RUN ? '[dry] +' : '+'} ${title.slice(0, 55)} (${col.city}, ${start.date}${endDate && endDate !== start.date ? `→${endDate}` : ''}) [${row.category_id}]${geo ? '' : ' (центр)'}`);
    }
  }

  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(`Готово: добавлено ${inserted}, пропущено дублей ${skipped}, событий прочитано ${scanned}, прошедших/далёких ${past}, Хойан ${hoiAn}, без даты ${noDate}, ошибок ${errorList} (${mins} мин)`);
}

const isDirectRun = /collect-tripcom-events\.mjs$/.test((process.argv[1] || '').replace(/\\/g, '/'));
if (isDirectRun && !process.env.COLLECT_TRIPCOM_NO_RUN) {
  main().catch((e) => {
    if (isQuotaError(e)) quotaSkip();
    console.error('Критическая ошибка:', e.message);
    process.exit(1);
  });
}
