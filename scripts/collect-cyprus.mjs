import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
// Сборщик событий Кипра: три источника → база Supabase (статус «на модерации»).
//   1) VisitCyprus — официальный календарь туристического ведомства (REST API
//      The Events Calendar: /wp-json/tribe/events/v1/events). Структурированные
//      поля, но координат нет — геокодим адрес площадки.
//   2) Cyprus Now (cyprusnow.app) — агрегатор с готовыми координатами площадок
//      (/api/events?city=...).
//   3) Cyprus.BZ — русскоязычная афиша острова: страницы событий перечисляются
//      sitemap-ом, данные лежат в JSON-LD (schema.org/Event).
//   4) Cyprus.BZ — афиши городов Восточного Кипра (Ая-Напа, Протарас,
//      Паралимни, Фамагуста): готовый JSON-LD со страницы города.
// Запуск: GitHub Actions по расписанию или вручную. Переменные окружения:
// SUPABASE_URL, SUPABASE_SERVICE_ROLE, DEEPSEEK_API_KEY (категория через LLM).
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { extractCategory } from './category-llm.mjs';
import { selectAll } from './db-rows.mjs';
import { districtOf, districtNear, districtOfCity, cityForPoint, snapDistrictLabel, isCityOnlyVenue, townFromName } from './cy-districts.mjs';
import { buildVenueCityRegistry, cityForVenue } from './venue-city.mjs';
import { cleanDescription } from './desc-junk.mjs';
import { cleanCardText } from './text-safe.mjs';
import { cleanEndTime } from './end-time-guard.mjs';
import { cnDuplicateOf } from './cy-duplicate-pages.mjs';
import { normWebsite, eventWebsite } from './site-url.mjs';
import { buildIntervalIndex, coveredByInterval } from './interval-cover.mjs';
import { buildVillageAggregates, coveredByVillageSeries } from './village-series.mjs';
import { cleanCurrency } from './currency.mjs';
import { cityQuota } from './city-quota.mjs';
import { cleanPhotoList } from './event-photo.mjs';
// Индекс интервалов живущих карточек: «многодневная карточка накрывает дату
// кандидата» ⇒ кандидат — копия (класс Leptos/Lefkara, запуск 331).
let intervalIndex = [];
// Живые сезонные агрегаты рождественских деревень (класс 687): недельные записи
// CN «Χριστουγεννιάτικο Χωριό <деревня>» под ними не вставляются.
let villageAggregates = [];


const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;
// Время площадки — кипрское (Asia/Nicosia). Источники отдают ISO в UTC
// (cyprus.bz: "2026-12-19T08:30:00+00:00" при показе на странице 10:30; cyprusnow API — то же),
// поэтому slice(11,16) писал UTC-час и карточки стояли на 2–3 часа раньше реального времени.
// Форматируем в часовом поясе острова: работает и для '+00:00', и для '+03:00'.
const CY_HM = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Nicosia', hour: '2-digit', minute: '2-digit', hour12: false,
});
function cyHM(iso) {
  const s = String(iso || '');
  if (!s) return null;
  // Формат VisitCyprus (Tribe API): "2026-10-17 20:00:00" — уже местное время острова.
  if (!s.includes('T')) return s.includes(' ') ? (s.slice(11, 16) || null) : null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(11, 16) || null;
  return CY_HM.format(d);
}
// Дата события тоже кипрская: 21:30Z 30.10 — это 00:30 31.10 по острову, а slice(0,10) давал 30.10.
const CY_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Nicosia', year: 'numeric', month: '2-digit', day: '2-digit' });
// ===== Обложка Cyprus Now по слагу страницы (канал 321) =====
// Лента отдаёт image_url/local_image_url не всегда (у ~50 живых карточек поля null),
// но их Storage держит обложку события по слагу: …/forecast-events/events/<slug>/cover-800.webp.
// Страховки: файл < MIN_BYTES — это thumb/заглушка, а ОДИН и тот же файл на РАЗНЫХ
// событиях — брендовая обложка организатора (Kuns Studio: md5 7272cdc5…, 52 844 б),
// такие обложкой не ставим: у карточки лучше пустая витрина, чем чужая картинка.
const CN_COVER_BASE = 'https://ygyeyprogpawmjzjyrew.supabase.co/storage/v1/object/public/forecast-events/events/';
const CN_COVER_MIN_BYTES = 8000; // настоящие карточки CN бывают 12.4 КБ (kosta-kritikos) — 15000 отсекало реальные
const CN_COVER_STUBS = new Set(['7272cdc5db952c7e2f00e17a156f6622', '7120a9bb717fa2e52a1bb030305ffeba']);
const cnCoverHashes = new Set();
let cnCoverTries = 0;
const CN_COVER_MAX_TRIES = 60;

async function cnCoverBySlug(pageUrl) {
  try {
    if (!pageUrl || cnCoverTries >= CN_COVER_MAX_TRIES) return null;
    const slug = new URL(pageUrl).pathname.split('/').filter(Boolean).pop();
    if (!slug) return null;
    cnCoverTries++;
    const url = `${CN_COVER_BASE}${slug}/cover-800.webp`;
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; events-map/1.0)' } });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < CN_COVER_MIN_BYTES) return null;
    const md5 = createHash('md5').update(buf).digest('hex');
    if (CN_COVER_STUBS.has(md5) || cnCoverHashes.has(md5)) return null;
    cnCoverHashes.add(md5);
    return url;
  } catch {
    return null;
  }
}

// Проверка «годится ли URL ленты как фото»: чужие CDN (eventor, allaboutlimassol и т.п. —
// настоящие фото источника) принимаются без запроса; их же Storage проверяется по размеру
// и хэшу. Результат кэшируется по URL — один и тот же файл у разных событий не качается дважды.
const cnImageCache = new Map();
const CN_OWN_HOST = 'ygyeyprogpawmjzjyrew.supabase.co';
async function cnImageUsable(url) {
  try {
    if (!String(url).includes(CN_OWN_HOST)) return true;
    if (cnImageCache.has(url)) return cnImageCache.get(url);
    let usable = true;
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; events-map/1.0)' } });
    if (!res.ok) usable = false;
    else {
      const buf = Buffer.from(await res.arrayBuffer());
      const md5 = createHash('md5').update(buf).digest('hex');
      if (buf.length < CN_COVER_MIN_BYTES || CN_COVER_STUBS.has(md5) || cnCoverHashes.has(md5)) usable = false;
      else cnCoverHashes.add(md5);
    }
    cnImageCache.set(url, usable);
    return usable;
  } catch {
    return false;
  }
}


// Фото карточки CN: сначала поля ленты (в т.ч. local_image_url — их Storage), и только
// если лента молчит — обложка по слагу страницы (cnCoverBySlug с фильтром уникальности).
async function cnPhotosFor(ev, pageUrl) {
  const direct = [ev.local_image_url, ev.image_url, ev.image, ev.cover_image].filter(Boolean);
  if (direct.length) {
    // Поля ленты тоже могут нести ЗАГЛУШКУ их Storage (7120a9bb…, 3.9 КБ на разных
    // событиях): проверяются те же правила, что и обложка по слагу, иначе чужая
    // картинка попадает на витрину мимо фильтра.
    const ok = [];
    for (const u of direct) {
      if (await cnImageUsable(u)) ok.push(u);
    }
    if (ok.length) return ok;
  }
  const cover = await cnCoverBySlug(pageUrl);
  return cover ? [cover] : [];
}

function cyDate(iso) {
  const s = String(iso || '');
  if (!s) return null;
  if (!s.includes('T')) return s.slice(0, 10) || null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) || null : CY_DATE.format(d);
}

const DRY_RUN = process.env.DRY_RUN === '1';

if ((!SUPABASE_URL || !SERVICE_ROLE) && !DRY_RUN) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE (или DRY_RUN=1 для проверки без записи)');
  process.exit(1);
}

const db = !SUPABASE_URL || !SERVICE_ROLE
  ? null
  : createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAX_EVENTS = Number(process.env.MAX_EVENTS || 150); // предохранитель на запуск
const DAYS_AHEAD = Number(process.env.DAYS_AHEAD || 120);  // горизонт планирования
const DESC_LIMIT = 3000;
const GEOCODE_PAUSE_MS = 1100; // лимит Nominatim: не чаще 1 запроса в секунду
// Nominatim отдаёт 403-HTML на браузерный UA (проверено 07.12.2026: Chrome-UA → HTML
// «Access blocked», идентификатор-UA → 200). Раньше геокодер Кипра молча возвращал
// null, и все карточки без координат источника падали на центровую константу города.
const GEO_UA = 'hermes-dot-events/1.0 (mypins.site)';
// Бюджет времени на источник: серверы Кипра отвечают рывками, без ограничения
// шаг может висеть часами (проверено: Cyprus.BZ отдаёт страницы по 30–60 с).
const BUDGET = {
  visitcyprus: 6 * 60000,
  // Бюджет снят С ЛОГА по шагам двух живых прогонов, а не делением всего шага на
  // число карточек (ошибка 921: 34 с/карточка = вся фаза Кипра, включая обход bz).
  // Замер: 05.11 (42119374968) Cyprus Now 22:13:10 → 22:15:20 = 130 с: 63 с ленты
  // 7 городов + 67 с на 18 вставок (≈3.7 с на карточку); 08.11 (42521511001) ленты
  // без вставок — 190 с (limassol/nicosia с offset-хвостами тяжелее всех).
  // Ожидание при квоте 120: 1–3 мин ленты + 120 × 3.7 с ≈ 9–13 мин, поэтому 20 мин
  // дают запас ~1.5×. Обход Cyprus.BZ (253–201 страница, 0 добавлений, свои 8 мин)
  // к этой квоте отношения не имеет. Дедлайн печатается («[дедлайн] … проход оборван»),
  // чтобы обрыв по времени не читался как исчерпание ленты.
  cyprusnow: 20 * 60000,
  cyprusbz: 8 * 60000,
  cyprusbzCities: 5 * 60000,
};
// Только выбранные источники (для отладки): ONLY=visitcyprus,cyprusbz
const ONLY = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const want = (name) => !ONLY.length || ONLY.includes(name);

// ===== Города Кипра: русское название + центр (fallback, если адрес не геокодится) =====
const CY_CITIES = {
  Лимасол: { lat: 34.7071, lng: 33.0226 },
  Никосия: { lat: 35.1856, lng: 33.3823 },
  Ларнака: { lat: 34.9182, lng: 33.6194 },
  Пафос: { lat: 34.7754, lng: 32.4245 },
  'Ая-Напа': { lat: 34.9889, lng: 33.9993 },
  Протарас: { lat: 35.0108, lng: 34.0573 },
  Паралимни: { lat: 35.0395, lng: 33.9835 },
  Фамагуста: { lat: 35.1205, lng: 33.9432 },
  Полис: { lat: 35.0354, lng: 32.4259 },
};

/** Английское написание города -> русское (единый вид поля city) */
const CITY_RU = {
  limassol: 'Лимасол', lemesos: 'Лимасол', lemessos: 'Лимасол',
  nicosia: 'Никосия', lefkosia: 'Никосия', lefkosa: 'Никосия', strovolos: 'Никосия', latsia: 'Никосия',
  larnaca: 'Ларнака', larnaka: 'Ларнака',
  paphos: 'Пафос', pafos: 'Пафос', peyia: 'Пафос', pейia: 'Пафос',
  'ayia napa': 'Ая-Напа', 'agia napa': 'Ая-Напа', ayanapa: 'Ая-Напа',
  'айя-напа': 'Ая-Напа', 'айя напа': 'Ая-Напа', 'ая напа': 'Ая-Напа',
  protaras: 'Протарас',
  paralimni: 'Паралимни',
  famagusta: 'Фамагуста', ammochostos: 'Фамагуста',
  polis: 'Полис', latchi: 'Полис',
  germasogeia: 'Лимасол', 'germasoyia': 'Лимасол', mesa: 'Лимасол', pyrgos: 'Лимасол',
  pissouri: 'Лимасол', episkopi: 'Лимасол', 'kolossi': 'Лимасол',
  kourion: 'Лимасол', 'kouklia': 'Пафос',
  // русские варианты — как есть
  лимасол: 'Лимасол', никосия: 'Никосия', ларнака: 'Ларнака', пафос: 'Пафос',
  'ая-напа': 'Ая-Напа', протарас: 'Протарас', паралимни: 'Паралимни', фамагуста: 'Фамагуста',
};

/** Город по латинскому/русскому тексту (площадка, slug, адрес) */
function cityRu(text) {
  const low = String(text || '').toLowerCase();
  if (!low) return '';
  for (const [key, ru] of Object.entries(CITY_RU)) {
    if (key.length > 3 && low.includes(key)) return ru;
  }
  for (const ru of Object.keys(CY_CITIES)) {
    if (low.includes(ru.toLowerCase())) return ru;
  }
  return '';
}

// Канон-города Кипра (метка `city` карточки) и их латинские формы. В адресах
// источника они пишутся как «Лимасол, Кипр», «Paphos», «Lemesos».
const CANON_CITY_FORMS = [
  ['Лимасол', ['лимасол', 'limassol', 'lemesos', 'лемесос']],
  ['Никосия', ['никосия', 'nicosia', 'lefkosia', 'lefkosa', 'λευκωσία']],
  ['Ларнака', ['ларнака', 'larnaca', 'larnaka', 'ларнака']],
  ['Пафос', ['пафос', 'paphos', 'pafos', 'πάφος']],
  ['Фамагуста', ['фамагуста', 'famagusta', 'ammochostos', 'αμμόχωστος']],
  ['Ая-Напа', ['ая-напа', 'ая напа', 'ayia napa', 'agia napa', 'αγία νάπα']],
  ['Протарас', ['протарас', 'protaras', 'πρωταράς']],
  ['Паралимни', ['паралимни', 'paralimni', 'παραλίμνι']],
  ['Полис', ['полис', 'polis', 'polis chrysochous', 'πόλις']],
];

/**
 * Канон-города, НАЗВАННЫЕ в адресе карточки (арбитр метки города).
 * Возвращает массив без повторов в порядке канона. Пустой массив = адрес
 * город не называет (улика только в пине/площадке). Класс 16.12.2026: bz-адрес
 * «Пафос» при метке «Лимасол» — метка по адресу.
 */
export function canonCitiesInAddress(address) {
  const low = String(address || '').toLowerCase();
  if (!low.trim()) return [];
  const out = [];
  for (const [canon, forms] of CANON_CITY_FORMS) {
    const hit = forms.some((f) => {
      let i = low.indexOf(f);
      while (i !== -1) {
        const before = i === 0 ? ' ' : low[i - 1];
        const after = low[i + f.length] || ' ';
        // Границы слова: «Полис» не должен ловиться внутри «Полисон», «Пафос» — в «Пафосский»
        if (!/[a-zа-яёα-ω]/.test(before) && !/[a-zа-яёα-ω]/.test(after)) return true;
        i = low.indexOf(f, i + 1);
      }
      return false;
    });
    if (hit) out.push(canon);
  }
  return out;
}

/**
 * Спор метки с адресом: адрес называет РОВНО ОДИН канон-город, и это не метка
 * карточки. Такой карточке нужен человек/страница источника (см. лог `[city-спор]`).
 */
export function addrCityConflict(city, address) {
  const cur = String(city || '').split(',')[0].trim().toLowerCase();
  const canon = canonCitiesInAddress(address);
  return canon.length === 1 && canon[0].toLowerCase() !== cur ? canon[0] : '';
}

// ===== Язык текста по письменности =====
// Агрегаторы (Cyprus Now) отдают греческие афиши под флагом 'en', а сборщик
// копировал текст источника в RU-поля: и русская, и английская страница такого
// события показывали греческий. Язык определяем по самим буквам, а не по
// подсказке источника: греческие (U+0370–U+03FF, U+1F00–U+1FFF) → 'el',
// кириллица → 'ru', иначе 'en'.
const GREEK_RE = /[\u0370-\u03FF\u1F00-\u1FFF]/;
const CYRILLIC_RE = /[\u0400-\u04FF]/;

/** Язык текста: 'el' | 'ru' | 'en' */
function detectLang(text) {
  const s = String(text || '');
  if (GREEK_RE.test(s)) return 'el';
  if (CYRILLIC_RE.test(s)) return 'ru';
  return 'en';
}

// Точка-«СТРАНА»: Cyprus Now при `venue_city: "Cyprus"` отдаёт вместо площадки
// центроид острова 35.126413,33.429859 — это поле в 15+ км от любого города, и
// карточка получает пин в пустоте (класс 691–694: Meltemi/Clay & Wine, Sine Volos).
// Такую точку источником площадки НЕ считаем: пин берём с адреса/площадки, а если
// геокодер не нашёл — из центра объявленного города.
const CY_COUNTRY_CENTROID = { lat: 35.126413, lng: 33.429859 };
function isCountryCentroid(lat, lng, tolDeg = 0.01) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return Math.abs(lat - CY_COUNTRY_CENTROID.lat) <= tolDeg && Math.abs(lng - CY_COUNTRY_CENTROID.lng) <= tolDeg;
}

/**
 * Грубый пин «уровень страны»: у обеих координат ≤1 знака после запятой.
 *
 * Класс 06.12.2026: у двух карточек cyprus.bz пин пришёл ровно 35,33 и 35,33.5
 * (Woofer Weekend и «Та Пезунья Тис Парасиейкус», оба Никосия) — это не площадка,
 * а поле острова. `isCountryCentroid` их НЕ ловит: он сверяется с одной константой
 * (35.126413, 33.429859) допуском 0.01°, а эти точки лежат в 7–12 км от неё.
 * Правило по точности, а не по константе: настоящие площадки приходят с 4–7
 * знаками (VinWonders 12.2186,109.241; Печату −8.8115,115.1), ошибка в 11 км
 * на знак у пина события невозможна. Такой пин выбрасываем и ищем место по адресу.
 */
function isCoarsePin(lat, lng, maxDecimals = 1) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const coarse = (v) => Math.abs(v * 10 ** maxDecimals - Math.round(v * 10 ** maxDecimals)) < 1e-9;
  return coarse(lat) && coarse(lng);
}

/** Ближайший крупный город по координатам — когда площадка названа незнакомо */
function nearestCity(lat, lng) {
  let best = null;
  let bestD = Infinity;
  for (const [name, c] of Object.entries(CY_CITIES)) {
    const d = (lat - c.lat) ** 2 + (lng - c.lng) ** 2;
    if (d < bestD) {
      bestD = d;
      best = name;
    }
  }
  return bestD < 0.35 ? best : best || 'Лимасол'; // ~60 км: остров целиком
}

// ===== Категории VisitCyprus -> наши id =====
const VC_CAT = {
  music: 'concert', 'musical/opera': 'concert', dance: 'concert', theatre: 'theatre',
  cinema: 'cinema', festivals: 'festival', festival: 'festival', cultural: 'festival',
  'art exhibition': 'exhibition', exhibition: 'exhibition', workshop: 'workshop',
  gastronomy: 'food', 'food & drink': 'food', 'food and drink': 'food', wine: 'food',
  lecture: 'lecture', business: 'conference', charity: 'meetup',
  sports: 'sport', basketball: 'sport', football: 'sport', tennis: 'sport', volleyball: 'sport',
  'beach tennis': 'sport', golf: 'sport', cycling: 'sport', running: 'sport', swimming: 'sport',
  sailing: 'sport', rowing: 'sport', diving: 'sport', 'bird watching': 'tour', hiking: 'tour',
  'taekwon-do': 'sport', shooting: 'sport', 'technology festival': 'festival',
};

// ===== Утилиты =====
function decodeEntities(s) {
  if (!s) return s;
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function stripHtml(html) {
  return decodeEntities(String(html || ''))
    .replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([^<]*)<\/a>/gi, (m, href, txt) => (txt.trim() ? `${txt.trim()} (${href})` : ''))
    .replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, DESC_LIMIT);
}

/** Цена из строки вида «€10 – €18», «Free», «€5, students free» → {price, currency, free} */
function parseCost(text) {
  const s = String(text || '').trim();
  if (!s) return {};
  if (/(free|бесплат|вход свободн|no charge|δωρεάν)/i.test(s) && !/€|\d/.test(s)) {
    return { price: 0, currency: 'eur', free: true };
  }
  const amounts = [...s.matchAll(/(?:€|EUR\s?)\s?(\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s?(?:€|EUR)/gi)]
    .map((m) => parseFloat((m[1] || m[2]).replace(',', '.')))
    .filter((n) => Number.isFinite(n));
  if (amounts.length) return { price: Math.min(...amounts), currency: 'eur', free: Math.min(...amounts) === 0 };
  if (/(free|бесплат|вход свободн|δωρεάν)/i.test(s)) return { price: 0, currency: 'eur', free: true };
  return {};
}

/** Ключ дубля: нормализованное название + дата (для сравнения по всей базе и внутри запуска) */
function normKey(title, date) {
  const t = decodeEntities(String(title || ''))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return `${t}|${String(date || '').slice(0, 10)}`;
}

const todayStr = () => new Date().toISOString().slice(0, 10);
const horizonStr = () => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + DAYS_AHEAD);
  return d.toISOString().slice(0, 10);
};

async function fetchText(url, accept = 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en,ru;q=0.8,el;q=0.6' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs = 60000) {
  const text = await fetchText(url, 'application/json', timeoutMs);
  try {
    return JSON.parse(text);
  } catch {
    // Cyprus Now отдаёт ответ медленно и может оборваться: достраиваем массив
    // из последних полностью полученных объектов.
    const start = text.indexOf('"events":[');
    if (start === -1) throw new Error('ответ не JSON');
    const body = text.slice(start + '"events":['.length);
    const cut = body.lastIndexOf('},{');
    if (cut === -1) throw new Error('ответ обрезан');
    return JSON.parse(`{"success":true,"events":[${body.slice(0, cut + 1)}]}`);
  }
}

/**
 * Забрать текст с «бюджетом времени»: часть серверов (cyprus.bz) отдаёт
 * большие файлы крайне медленно и обрывает соединение. Возвращаем то, что
 * успели прочитать — для sitemap этого достаточно (обрезанный XML всё ещё
 * содержит полные <loc>-записи).
 */
// Последний URL, который реально отдал сервер (после 301/302). Нужен, чтобы
// страницы, которые источник слил в другую (cyprus.bz/event/<a> → 301 → /event/<b>),
// не превращались в отдельные карточки: в базу пишем канонический адрес, и его
// находит проверка `bzPages` при следующем сборе.
let lastFetchUrl = null;

async function fetchPartial(url, budgetMs = 90000, accept = 'application/xml,text/html;q=0.9,*/*;q=0.8') {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budgetMs);
  let text = '';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'ru,en;q=0.8' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    lastFetchUrl = res.url || url;
    const reader = res.body?.getReader();
    if (!reader) return await res.text();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
  } catch {
    // таймаут/обрыв — работаем с прочитанным
  } finally {
    clearTimeout(timer);
  }
  if (!text) throw new Error('пустой ответ');
  return text;
}

// ===== Геокодинг (Nominatim, 1 запрос в секунду, с кэшем) =====
const geoCache = new Map();
let lastGeo = 0;

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Части запроса к геокодеру из полей источника.
 *
 * У cyprus.bz адрес приходит мусорным: ровно «Cyprus, Cyprus» — страна вместо
 * улицы. Запрос «<площадка>, Cyprus, Cyprus, Nicosia, Cyprus» Nominatim сводил
 * к произвольной точке страны (30.10.2026: семь карточек получили точку поля
 * 35.129393,33.229783 в 10–15 км от Никосии). Страну и повторы из запроса
 * выбрасываем; `streetHint` говорит, есть ли в адресе улика улицы (номер дома
 * или тип улицы) — без неё точка геокодера далеко от города считается «страной».
 */
function geoQueryParts(src, countryWords = ['cyprus', 'кипр', 'κύπρος', 'κυπρος', 'kypros']) {
  const countryOnly = (s) => countryWords.includes(String(s || '').trim().toLowerCase());
  const parts = [];
  for (const raw of [src.venue, src.address, src.cityEn || src.city]) {
    for (const piece of String(raw || '').split(',')) {
      const p = piece.trim();
      if (!p || countryOnly(p)) continue;
      if (parts.some((x) => x.toLowerCase() === p.toLowerCase())) continue;
      parts.push(p);
    }
  }
  const streetHint =
    parts.some((p) => /\d/.test(p)) || parts.some((p) => /(str\.?|street|avenue|ave\.?|road|οδός|λεωφ|улиц)/i.test(p));
  // Адрес-заглушка = адрес есть, но целиком состоит из названия страны/повторов
  // (у cyprus.bz встречается ровно «Cyprus, Cyprus»). Только такой адрес нельзя
  // геокодить всерьёз; пустой/короткий адрес деревни («Argaka») — законный.
  const addrPieces = String(src.address || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // «Unknown» — тоже заглушка источника, а не адрес.
  const junkWord = (p) => countryOnly(p) || ['unknown', 'n/a', '-', '—'].includes(p.toLowerCase());
  const junkAddress = addrPieces.length > 0 && addrPieces.every(junkWord);
  // Первое НАЗВАНИЕ места в запросе (площадка/деревня/улица) — не страна и не
  // объявленный город. Нужно, чтобы отличить «геокодер нашёл названное место,
  // просто оно далеко от центра города» (деревня Koilani) от «вернул произвольное
  // поле страны» (класс 587): в первом случае фолбэк на центр города — ошибка.
  const cityNames = new Set(
    [src.city, src.cityEn].filter(Boolean).map((s) => String(s).trim().toLowerCase()),
  );
  const placeToken =
    parts.find((p) => !countryOnly(p) && !cityNames.has(p.toLowerCase()) && p.length >= 4) || null;
  return { parts, streetHint, junkAddress, placeToken };
}

/**
 * Запрос геокодера содержит ТОЛЬКО объявленный город (см. класс 31.12.2026):
 * `venue` пуст, а все части запроса — токены имени города/страны. Геокодер в
 * таком запросе площадку не ищет, он отдаёт узел города, который у Nominatim
 * бывает в другой части города (Никосия → 35.1746503,33.3638783, Lefkoşa).
 * Таким карточкам пин = центровая константа города (CY_CITIES).
 */
function geoQueryCityOnly(src, parts = geoQueryParts(src).parts) {
  if (String(src.venue || '').trim()) return false;
  if (!Array.isArray(parts) || !parts.length) return false;
  const countryW = ['cyprus', 'кипр', 'κύπρος', 'κυπρος', 'kypros'];
  const tok = (s) =>
    String(s || '')
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((t) => t.length >= 3);
  const cityTok = new Set(
    [...tok(src.city), ...tok(src.cityEn)].filter((t) => !countryW.includes(t)),
  );
  if (!cityTok.size) return false;
  return parts.every((p) => {
    const t = tok(p);
    return t.length > 0 && t.every((x) => cityTok.has(x) || countryW.includes(x));
  });
}

/**
 * Площадка, названная в ОПИСАНИИ записи («Location: Church Square, Kantou»,
 * «Место проведения: Церковная площадь, Канту»), когда поле `venue` пустое и
 * адрес пришёл уровня города.
 *
 * Класс 07.12.2026: у Cyprus Now `venue_name`/`venue_lat` = null, `address` =
 * «Лимасол, Кипр», а деревня и площадь названы только в тексте — пин падал на
 * центровую константу города (4 карточки: Канту, Эпископи, Колосси ×2, пин в
 * 8–12 км от места). Берём ровно имя места: до «Дата/Date/Время/Адрес/…» и без
 * прозы; длинную фразу площадкой не считаем.
 */
function placeFromDescription(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const m = /^(?:Location|Venue|Место проведения|Место|Τοποθεσία)\s*:\s*(.+)$/i.exec(s);
  if (!m) return '';
  let rest = m[1];
  const cut = /[.;]?\s*(?:Дата|Date|Время|Time|Начало|Start|Адрес|Address|Организатор|Organizer|Телефон|Phone|Вход|Entry)\s*:/i.exec(rest);
  if (cut) rest = rest.slice(0, cut.index);
  rest = rest.replace(/[.\s]+$/, '').trim();
  if (!rest || rest.length > 80) return '';
  return rest;
}

/**
 * Правило «точка-страна»: пин на центр объявленного города ставим ТОЛЬКО если
 * адрес источника — заглушка (страна/«Unknown») И геокодер не нашёл названное
 * место (или названия не было вовсе).
 *
 * Класс 03.11.2026: у карточки «Afamia Festival 2026 @ Koilani» адрес был
 * «Cyprus, Cyprus», а площадкой — деревня Koilani (реальная точка 34.8390,32.8536,
 * 22 км от центра Лимасола). Прежнее условие «junkAddress + >8 км» отбрасывало
 * верную точку деревни и ставило центр Лимасола — тот же дефект «событие в деревне,
 * а пин в городе», который лечили в данных (dot-cy-village-pin-fix.mjs), но теперь
 * его воспроизводил сам сборщик.
 */
function countryFieldFallback({ junkAddress, placeToken, geoName, distKm, thresholdKm = 8 }) {
  if (!junkAddress) return false;
  if (!(distKm > thresholdKm)) return false;
  const token = String(placeToken || '').toLowerCase();
  const found = String(geoName || '').toLowerCase();
  if (token.length >= 4 && found.includes(token)) return false;
  return true;
}

/**
 * Адрес карточки из полей источника: страна вместо улицы — не адрес.
 *
 * Класс 14.11.2026: у cyprus.bz `location.name` и `addressLocality` приходят
 * строкой «Cyprus», и карточка печатала адрес «Cyprus, Cyprus» (живых таких
 * 9). Геокодер такую заглушку уже не получает (`geoQueryParts`), но в поле
 * `address` она уезжала в базу и на витрину. Правило: страну, служебные
 * «Unknown» и повторы выбрасываем; что осталось — адрес; ничего не осталось —
 * фолбэк (город) либо null, но НЕ строка страны.
 */
const ADDR_COUNTRY_WORDS = ['cyprus', 'кипр', 'κύπρος', 'κυπρος', 'kypros', 'unknown', 'n/a', '-', '—'];
const ADDR_COUNTRY_LABELS = ['cyprus', 'кипр', 'κύπρος', 'κυπρος', 'kypros'];
/**
 * Место = СТРАНА у cyprus.bz ⇒ это страница СЕРИИ (гастроли/прокат по острову),
 * а не площадка: `location.name` и `addressLocality` = «Cyprus», улицы нет.
 * Класс 30.12.2026 (bz 41be «The Cat in the Hat»): такая страница давала
 * карточку-интервал 16→31.01 с city «Пафос» и пином, который поставил геокодер
 * заглушки страны, — города и площадки у записи нет вовсе. Пропускать такую
 * запись: города для метки и точки для пина источник не даёт.
 */
function bzCountryOnlyLocation(loc) {
  if (!loc || typeof loc !== 'object') return false;
  const addr = loc.address || {};
  if (String(addr.streetAddress || '').trim()) return false;
  const name = String(loc.name || '').trim().toLowerCase();
  const locality = String(addr.addressLocality || '').trim().toLowerCase();
  const isCountry = (s) => ADDR_COUNTRY_LABELS.includes(s);
  if (!isCountry(name) && !isCountry(locality)) return false;
  const ok = (s) => !s || isCountry(s);
  return ok(name) && ok(locality);
}
function cardAddress(parts, fallback = null) {
  const out = [];
  let countryWord = null;
  for (const raw of Array.isArray(parts) ? parts : [parts]) {
    for (const piece of String(raw || '').split(',')) {
      const p = piece.trim();
      if (!p) continue;
      const low = p.toLowerCase();
      if (ADDR_COUNTRY_LABELS.includes(low)) countryWord = countryWord || p;
      if (ADDR_COUNTRY_WORDS.includes(low)) continue;
      if (out.some((x) => x.toLowerCase() === low)) continue;
      out.push(p);
    }
  }
  if (!out.length) {
    // Фолбэк — обычно канон города («Лимасол, Кипр»); его не режем, но если он
    // сам целиком заглушка («Cyprus») — адреса нет вовсе.
    if (!fallback) return null;
    const hasReal = String(fallback)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((p) => !ADDR_COUNTRY_WORDS.includes(p.toLowerCase()));
    return hasReal ? String(fallback) : null;
  }
  // Один содержательный элемент — это город или площадка, а не улица: страну
  // сохраняем, иначе канон «Ларнака, Кипр» превращался в «Ларнака» и ключ
  // дедупа city|title+address расходился с уже собранными карточками (885).
  if (out.length === 1 && countryWord) return `${out[0]}, ${countryWord}`;
  return out.join(', ');
}

async function geocode(query) {
  const key = String(query || '').trim().toLowerCase();
  if (!key) return null;
  if (geoCache.has(key)) return geoCache.get(key);
  const wait = Math.max(0, GEOCODE_PAUSE_MS - (Date.now() - lastGeo));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGeo = Date.now();
  let out = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`,
      { headers: { 'User-Agent': GEO_UA, Accept: 'application/json', 'Accept-Language': 'en' }, signal: ctrl.signal },
    );
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.[0]) {
        out = {
          lat: parseFloat(data[0].lat),
          lng: parseFloat(data[0].lon),
          // display_name нужен, чтобы отличить «нашёл названное место» от
          // «вернул произвольную точку страны» (см. countryFieldFallback).
          name: String(data[0].display_name || data[0].name || ''),
          // class/type нужны стражу «топоним из заголовка»: принимать только
          // населённые пункты (place/village|hamlet|town), а не улицы и POI.
          cls: String(data[0].class || ''),
          type: String(data[0].type || ''),
        };
      }
    }
  } catch {
    out = null;
  }
  geoCache.set(key, out);
  return out;
}

/**
 * Точка площадки по подсказке из описания. Nominatim часто не знает ИМЯ площади
 * («Church Square, Kantou» → []), но знает деревню — поэтому второй запрос идёт
 * по последнему элементу подсказки (населённый пункт). Точка принимается, только
 * если геокодер узнал этот токен в display_name; иначе null (пин остаётся на
 * прежнем пути, хуже не станет).
 */
async function geocodePlaceHint(hint, city) {
  const tok = String(hint || '').split(',').pop().trim();
  if (tok.length < 4) return null;
  const queries = [
    [hint, city, 'Cyprus'],
    [tok, city, 'Cyprus'],
  ];
  for (const q of queries) {
    const geo = await geocode(q.filter(Boolean).join(', '));
    if (geo && String(geo.name || '').toLowerCase().includes(tok.toLowerCase())) return geo;
  }
  return null;
}

// ===== Деревня в НАЗВАНИИ при адресе уровня города (класс 1511/1512) =====
// Пин ставить по деревне/площадке, названной в заголовке, когда адрес источника —
// только город: иначе геокодер получает «<город>, Cyprus» и событие в 8–18 км
// (Kantou, Episkopi, Kolossi ×2, Lofou, Oroklini) стоит в центре города. Ремонт
// статической таблицей id (08.10) класс не закрывает — новые карточки приходят с
// тем же дефектом.
const CITY_DISTRICT = {
  Лимасол: 'limassol',
  Ларнака: 'larnaca',
  Никосия: 'nicosia',
  Пафос: 'paphos',
  Полис: 'paphos',
  'Ая-Напа': 'famagusta',
  Протарас: 'famagusta',
  Паралимни: 'famagusta',
  Фамагуста: 'famagusta',
};
const VILLAGE_PLACE_TYPES = ['village', 'hamlet', 'town', 'isolated_dwelling', 'locality', 'suburb', 'neighbourhood'];
const TITLE_STOP_WORDS = new Set(
  `the and for with from into your this that there here kids child children family families
  festival party night live show music concert event events season opening closing special
  christmas xmas halloween easter summer winter autumn spring weekend week daily every
  village square beach sunset sunrise dinner lunch brunch market workshop tour trip camp
  yoga dance opera theatre theater ballet comedy movie film screening charity community
  edition presents preset hosted open free tickets ticket info more than just all new
  january february march april may june july august september october november december
  monday tuesday wednesday thursday friday saturday sunday
  endless authentic play rocky strawberry land historic tree lighting island people
  sewing soft program programme municipal municipality ceremony cinema cinemas award
  conference gala grand international edition series episode biograph biographic drama
  walk lighting celebration celebrations illuminated illumination`
    .split(/\s+/)
    .filter(Boolean),
);

/** Кандидаты-топонимы из заголовка: слова/два-три слова с заглавной буквы. */
function titleVillageCandidates(title) {
  const words = String(title || '').match(/[A-Za-z][A-Za-z'’-]{2,}/g) || [];
  const good = [];
  for (const w of words) {
    const low = w.toLowerCase();
    if (low.length < 4) continue;
    if (TITLE_STOP_WORDS.has(low)) continue;
    if (!/^[A-Z]/.test(w)) continue;
    good.push(w);
  }
  const out = [];
  for (let i = 0; i < good.length; i++) {
    out.push(good[i]);
    if (good[i + 1]) out.push(`${good[i]} ${good[i + 1]}`);
  }
  // Топоним в названии почти всегда стоит ПОСЛЕ предлога места («… in Deryneia»,
  // «… at Ktima Camelot»), а первые слоты бюджета съедали служебные слова:
  // «Christmas Strawberry Land in Deryneia» тратил 4 попытки на Strawberry/
  // Land, и настоящая деревня не пробовалась ни разу (замер 1514: 0 принятых
  // при 3.8 запроса на карточку). Порядок: хвост после последнего предлога
  // места — первым, дальше остальные кандидаты.
  const tail = [];
  const re = /(?:\bin\b|\bat\b|\bnear\b|\bfrom\b|\bof\b|\bto\b)\s+((?:[A-Z][A-Za-z'’-]{2,})(?:\s+[A-Z][A-Za-z'’-]{2,})*)/g;
  let m;
  while ((m = re.exec(String(title || ''))) !== null) {
    for (const w of m[1].match(/[A-Za-z][A-Za-z'’-]{2,}/g) || []) {
      if (out.includes(w) && !tail.includes(w)) tail.push(w);
    }
  }
  return [...new Set([...tail, ...out])];
}

/**
 * Принять ли точку геокодера по топониму из заголовка.
 * Требуется: тип места — населённый пункт (place/village|hamlet|town|locality…)
 * ИЛИ административная единица деревни (boundary/administrative — у кипрских
 * деревень OSM часто нет place-узла, зато есть граница с центром в самой деревне),
 * токен есть в display_name, округ точки совпадает с округом объявленного города,
 * сдвиг от центра города 3–60 км. Иначе null — пин остаётся прежним.
 */
function titleVillageAccept({ geo, token, city, distFromCityKm }) {
  if (!geo || !token) return null;
  const type = String(geo.type || '').toLowerCase();
  const cls = String(geo.cls || '').toLowerCase();
  const name = String(geo.name || '').toLowerCase();
  const tok = String(token).toLowerCase();
  const isPlace = cls === 'place' && VILLAGE_PLACE_TYPES.includes(type);
  // boundary/administrative — ВТОРОЙ законный вид деревни (замер 1516 на шести
  // карточках класса 1511/1512): Kantou, Episkopi, Kolossi, Oroklini и Deryneia
  // приходят именно так, точкой ровно в центре деревни (совпало с арбитром 1512
  // до 7 знаков), а place/village есть только у Lofou. Без этой ветки страж 1513
  // реально закрывал 1 деревню из 6.
  const isAdmin = cls === 'boundary' && type === 'administrative';
  if (!isPlace && !isAdmin) return null;
  if (!name.includes(tok)) return null;
  // У админ-единицы токен обязан быть в САМОМ имени объекта (первый компонент
  // display_name): иначе «Kolossi» мог бы совпасть по району в хвосте строки.
  if (isAdmin && !name.split(',')[0].includes(tok)) return null;
  const district = CITY_DISTRICT[city];
  if (!district || !name.includes(district)) return null;
  if (!(distFromCityKm >= 3 && distFromCityKm <= 60)) return null;
  return geo;
}

/** Ремонт пина по топониму из заголовка (адрес источника — только город). */
// Бюджет Nominatim на этот страж: без него карточки с адресом уровня города
// тратят до 4 запросов каждая (замер 1514: 3.8 на карточку, 51 из 82 карточек
// с ASCII-кандидатами, т.е. ~190 бесполезных запросов за прогон при паузе 1.1 с
// = +3.5 мин к шагу Кипра). Точные деревни почти всегда идут первыми после
// предлога места, поэтому 20 попыток на прогон хватает.
const TITLE_GEO_BUDGET = 20;
let titleGeoLeft = TITLE_GEO_BUDGET;
async function geocodeTitleVillage(title, city, center) {
  if (!center) return null;
  for (const token of titleVillageCandidates(title).slice(0, 4)) {
    if (titleGeoLeft <= 0) return null;
    titleGeoLeft--;
    const geo = await geocode(`${token}, Cyprus`);
    const dist = geo ? haversineKm(geo.lat, geo.lng, center.lat, center.lng) : 0;
    const ok = titleVillageAccept({ geo, token, city, distFromCityKm: dist });
    if (ok) {
      console.log(`  [пин по названию] «${token}» -> ${ok.lat.toFixed(4)},${ok.lng.toFixed(4)} (${ok.type}, ${dist.toFixed(1)} км от центра «${city}»)`);
      return ok;
    }
  }
  return null;
}

// ===== Канонический ключ страницы Cyprus.BZ =====
// Одна и та же карточка живёт под двумя слагами: /ru/event/<id>/... и
// /en/event/<id>/... (плюс /event/<id>/<slug> в карте сайта) с РАЗНЫМИ
// переводами названия. Поэтому normKey(title|start_date) и множество website
// их не склеивают, и копия вставляется заново (Rantevou дал три копии).
// Ключ страницы = host + /event/<id>/ — одинаков для всех слагов.
function canonBzPage(u) {
  const s = (u || '').trim();
  const m = /^https?:\/\/(?:www\.)?cyprus\.bz\/(?:[a-z]{2}\/)?event\/([^/?#]+)/i.exec(s);
  return m ? `cyprus.bz/event/${m[1].toLowerCase()}` : null;
}

// Страницы-серии Cyprus.BZ: каноническая страница, давшая ≥2 карточки на РАЗНЫЕ даты
// (subEvent[] в JSON-LD). Только их сборщик перечитывает повторно (см. bzPageSkip).
function bzSeriesPagesFrom(rows) {
  const dates = new Map();
  for (const e of (rows || [])) {
    const pg = canonBzPage(e && e.website);
    if (!pg) continue;
    if (!dates.has(pg)) dates.set(pg, new Set());
    const d = String((e && e.start_date) || '').slice(0, 10);
    if (d) dates.get(pg).add(d);
  }
  return new Set([...dates].filter(([, s]) => s.size >= 2).map(([pg]) => pg));
}

// Решение «пропустить страницу bz без скачивания»: серия из bzSeriesPages идёт в обход
// page-skip (уже собранные даты отсеет seen по title|start_date).
function bzPageSkip(url, websites, bzPages, bzSeriesPages) {
  const canon = canonBzPage(url);
  if (canon && bzSeriesPages && bzSeriesPages.has(canon)) return false;
  return websites.has(url) || !!(canon && bzPages.has(canon));
}

// ===== Дедупликация по базе =====
async function existingKeys() {
  if (!db) return { keys: new Set(), websites: new Set(), bzPages: new Set(), bzSeriesPages: new Set(), venues: new Map(), rows: 0 };
  let data;
  try {
    // Постранично (selectAll): PostgREST отдаёт максимум 1000 строк на запрос,
    // поэтому одиночный select оставлял без ключей все события за первой
    // тысячей — они вставлялись заново на каждом прогоне, а счётчик
    // «добавлено» показывал их как новые (их потом сносил dedupe-events.mjs).
    data = await selectAll(db, 'events', 'title, start_date, end_date, status, website, city, address, lat, lng', {
      log: (msg) => console.log(`  ключи дублей — ${msg}`),
    });
  } catch (e) {
    // Пустой набор ключей означает повторную вставку всей ленты источника:
    // лучше упасть, чем наплодить дублей — следующий прогон по расписанию
    // прочитает ключи и доберёт события.
    throw new Error(`не удалось прочитать ключи дублей: ${e.message}`);
  }
  const rows = data || [];
  const keys = new Set(rows.map((e) => normKey(e.title, e.start_date)));
  intervalIndex = buildIntervalIndex(rows);
  villageAggregates = buildVillageAggregates(rows);
  // Ссылки на уже обработанные страницы источников: Cyprus.BZ отдаёт страницы
  // по 30+ секунд, поэтому повторно их не скачиваем — каждый запуск продвигается
  // глубже по карте сайта, а не топчется на первых страницах.
  const websites = new Set(rows.map((e) => (e.website || '').trim()).filter(Boolean));
  // Канонические страницы Cyprus.BZ: одна страница под разными слагами
  // (ru/en) — по этому набору копия события не скачивается и не вставляется.
  const bzPages = new Set(rows.map((e) => canonBzPage(e.website)).filter(Boolean));
  // Страницы-серии Cyprus.BZ: одна страница отдала НЕСКОЛЬКО Event на разные даты
  // (subEvent). Их надо перечитывать, иначе page-skip по websites/bzPages навсегда
  // закрывает страницу и новые даты серии (добавленные позже) не доезжают.
  const bzSeriesPages = bzSeriesPagesFrom(rows);
  return { keys, websites, bzPages, bzSeriesPages, rows: rows.length, venues: buildVenueCityRegistry(rows) };
}

// ===== Запись события =====
const stats = { visitcyprus: 0, cyprusnow: 0, cyprusbz: 0, cyprusbzCities: 0, skipped: 0, bzDup: 0, coverDup: 0, villageDup: 0, errors: 0 };

async function save(row, seen, opts = {}) {
  const key = normKey(row.title, row.start_date);
  if (!row.title || !row.start_date) return false;
  if (seen.has(key)) {
    stats.skipped++;
    return false;
  }
  if (row.start_date < todayStr() || row.start_date > horizonStr()) {
    stats.skipped++;
    return false;
  }
  // Многодневная карточка того же события уже накрывает эту дату — это копия
  // записи ленты (Leptos/Lefkara), а не новое событие. Серии (series_count > 1)
  // не сворачиваем: это разные издания/заезды одного турнира.
  if (coveredByInterval(intervalIndex, row, opts)) {
    stats.skipped++;
    stats.coverDup++;
    return false;
  }
  // Недельная запись рождественской деревни под живым сезонным агрегатом
  // (класс 687, возвращался трижды): агрегат уже показывает сезон целиком,
  // отдельный выходной — его день, а не новое событие. Сравнение по имени
  // деревни через транслит, поэтому соседняя деревня того же округа не страдает.
  if (coveredByVillageSeries(villageAggregates, row)) {
    console.log(`  [деревня-серия] ${String(row.title).slice(0, 55)} (${row.start_date}) — день сезонного агрегата`);
    stats.skipped++;
    stats.villageDup++;
    return false;
  }
  const { error } = DRY_RUN || !db ? { error: null } : await db.from('events').insert(row);
  if (error) {
    stats.errors++;
    console.error(`  Ошибка вставки «${row.title.slice(0, 45)}»: ${error.message}`);
    return false;
  }
  seen.add(key);
  console.log(`  ${DRY_RUN ? '[dry] +' : '+'} ${row.title.slice(0, 60)} (${row.city}, ${row.start_date}${row.start_time ? ' ' + row.start_time.slice(0, 5) : ''}) [${row.category_id}]`);
  return true;
}

/** Общая сборка строки события из нормализованных полей источника */
async function buildRow(src) {
  // Город источника может прийти латиницей («limassol», «nicosia») — нормализуем
  // его в русский канон через cityRu, иначе на карте появляются города-дубли
  // («limassol, Кипр» рядом с «Лимасол, Кипр») и ломается фильтр по городу.
  let city =
    cityRu(src.city || '') ||
    src.city ||
    cityRu(`${src.venue || ''} ${src.address || ''} ${src.title || ''}`) ||
    '';
  let lat = src.lat;
  let lng = src.lng;
  // Источник отдал центроид острова вместо площадки (CN при venue_city «Cyprus») —
  // такой пин выбрасываем и ищем площадку по адресу; если не нашлась, ниже сработает
  // фолбэк на центр объявленного города (класс 691–694, карточка не стоит в поле).
  if (isCountryCentroid(lat, lng) || isCoarsePin(lat, lng)) {
    console.log(
      `  [пин-страна] источник дал грубую точку/центроид острова ${lat.toFixed(6)},${lng.toFixed(6)} -> ищу площадку/город: ${String(src.title || '').slice(0, 40)}`,
    );
    lat = null;
    lng = null;
  }
  const { parts: geoParts, streetHint, junkAddress, placeToken } = geoQueryParts(src);
  let geoName = '';
  if ((lat == null || lng == null) && geoParts.length) {
    // Площадка, названная ТОЛЬКО в описании (Cyprus Now: venue_name=null, адрес
    // уровня города «Лимасол, Кипр», а деревня/площадь — в тексте записи).
    // Класс 07.12.2026: 4 карточки стояли ровно на центровой константе Лимассола,
    // хотя описание называло Канту/Эпископи/Колосси в 8–12 км. Принимаем точку
    // подсказки только если геокодер УЗНАЛ названное место (токен в display_name),
    // иначе пин уехал бы дальше, чем стоит сейчас.
    const hint = !streetHint && !String(src.venue || '').trim() ? placeFromDescription(src.description) : '';
    let hintOk = false;
    if (hint) {
      const geoHint = await geocodePlaceHint(hint, src.cityEn || src.city || '');
      if (geoHint) {
        lat = geoHint.lat;
        lng = geoHint.lng;
        geoName = geoHint.name || '';
        hintOk = true;
        console.log(
          `  [пин по описанию] «${hint}» -> ${lat.toFixed(4)},${lng.toFixed(4)}: ${String(src.title || '').slice(0, 40)}`,
        );
      }
    }
    if (!hintOk) {
    // Адрес источника уровня города (площадки нет, улики улицы нет), а деревня/
    // площадка названа в ЗАГОЛОВКЕ: геокодим топоним, иначе пин = центр города
    // (класс 1511/1512: Kantou, Episkopi, Kolossi, Lofou, Oroklini в 8–18 км).
    let titleOk = false;
    if (!String(src.venue || '').trim() && !streetHint) {
      const titleGeo = await geocodeTitleVillage(src.title, city, CY_CITIES[city] || null);
      if (titleGeo) {
        lat = titleGeo.lat;
        lng = titleGeo.lng;
        geoName = titleGeo.name || '';
        titleOk = true;
      }
    }
    if (!titleOk && geoQueryCityOnly(src, geoParts)) {
      // Класс 31.12.2026: у CN-карточек без venue и адресом уровня города
      // («Никосия, Кипр») запрос к геокодеру = ТОЛЬКО название города, и
      // Nominatim отдаёт узел place/city 35.1746503,33.3638783 (Lefkoşa, ~1.5 км
      // от центра Никосии) — на этой точке стояли 7 живых карточек с разными
      // city-wide событиями. Геокодер тут площадку не ищет; фолбэк — центровая
      // константа объявленного города, как при пустом геокоде.
      console.log(
        `  [гео-город] запрос = только «${city}», пин по центру города: ${String(src.title || '').slice(0, 40)}`,
      );
    } else if (!titleOk) {
    const geo = await geocode([...geoParts, 'Cyprus'].join(', '));
    if (geo) {
      lat = geo.lat;
      lng = geo.lng;
      geoName = geo.name || '';
    } else {
      const second = await geocode([...(geoParts.slice(0, 1)), src.cityEn || src.city || '', 'Cyprus'].filter(Boolean).join(', '));
      if (second) {
        lat = second.lat;
        lng = second.lng;
        geoName = second.name || '';
      }
    }
    }
    }
  }
  // Город не определён, но координаты есть — берём ближайший крупный город Кипра
  if (!city) city = lat != null && lng != null ? nearestCity(lat, lng) : 'Лимасол';
  const center = CY_CITIES[city] || CY_CITIES[nearestCity(lat ?? 34.7, lng ?? 33.03)];
  // Точка-«страна»: адрес-заглушка (у cyprus.bz встречается адрес ровно
  // «Cyprus, Cyprus»), а геокодер отдал место в десятках км от города — это не
  // площадка, пин ставим в центр объявленного города.
  // Важно: условие именно `junkAddress`, а не «нет улики улицы» — иначе события
  // деревень (Argaka, Askas, Klirou, Ливадия) теряли свою верную точку и ехали
  // в центр объявленного города (28 ложных срабатываний в прогоне 41092024829).
  if (
    lat != null &&
    lng != null &&
    countryFieldFallback({
      junkAddress,
      placeToken,
      geoName,
      distKm: haversineKm(lat, lng, center.lat, center.lng),
    })
  ) {
    console.log(`  [гео-страна] ${lat.toFixed(6)},${lng.toFixed(6)} -> центр «${city}»: ${String(src.title || '').slice(0, 40)}`);
    lat = center.lat;
    lng = center.lng;
  }
  lat = lat ?? center.lat;
  lng = lng ?? center.lng;

  // Кипр: метка города от источника врёт (cyprus.bz отдаёт «limassol» для площадки
  // в Paliometocho, округ Никосия). Сверяем округ метки с округом точки и при
  // расхождении берём город по координатам — иначе карточка стоит в чужом городе,
  // а фильтр по городу на карте расщепляется. Если координаты — fallback-центр
  // города (геокодер не нашёл площадку), округа совпадут и метка не меняется.
  const dPoint = districtOf(lat, lng) || districtNear(lat, lng);
  const dLabel = districtOfCity(city);
  if (dPoint && dLabel && dPoint !== dLabel) {
    const byPoint = cityForPoint(lat, lng);
    if (byPoint && byPoint !== city) {
      console.log(`  [city по точке] «${city}» (${dLabel}) -> «${byPoint}» (${dPoint}): ${String(src.title || '').slice(0, 50)}`);
      city = byPoint;
    }
  }

  // Класс 16.12.2026 (карточка bz «ментальная усталость от ИИ», 3fcd/40a4):
  // источник отдал addressLocality «Пафос», но листинг шёл по городу limassol,
  // а геокодер вернул дом в Лимасоле ⇒ город по точке согласился с ошибочным
  // пином. НАЗНАЧИТЬ город по адресу НЕЛЬЗЯ: адрес в источниках Кипра бывает
  // и ЯРЛЫКОМ агрегатора («Пафос, Кипр» у событий на площади Полиса —
  // правка 1610), и ЧАСТЬЮ ИМЕНИ площадки («Famagusta Gate» в Никосии).
  // Поэтому громкий лог `[city-спор]` для разбора, а не молчаливая смена метки.
  const addrCanon = canonCitiesInAddress(src.address || '');
  if (addrCanon.length === 1 && addrCanon[0] !== city) {
    console.log(
      `  [city-спор] метка «${city}», адрес называет «${addrCanon[0]}» (${String(src.address || '').slice(0, 50)}): ${String(src.title || '').slice(0, 50)}`,
    );
  }

  const cat = (await extractCategory(src.description || src.title, src.catHint)) || src.category || 'festival';

  // Описание-ярлык («Balletto di Milano» = строка состава) и описание, повторяющее
  // заголовок, в поле описания не пишем: на карточке это рендерится как обрывок
  // или дубль названия в блоке «О событии».
  const cTitle = cleanCardText(src.title);
  const desc = cleanCardText(cleanDescription(src.description, cTitle));

  // Язык по письменности: греческий заголовок важнее подсказки источника,
  // иначе агрегатор помечает греческую афишу как английскую.
  const titleLang = detectLang(src.title);
  const descLang = detectLang(src.description);
  const greek = titleLang === 'el' || descLang === 'el';
  const lang = titleLang === 'en' ? (src.lang || 'en') : titleLang;

  return {
    title: cTitle,
    // Греческий текст в RU-поля НЕ копируем (иначе RU-страница показывает
    // греческую афишу): перевод подставит scripts/backfill-translations.mjs.
    title_ru: titleLang === 'el' ? null : cTitle,
    description: desc,
    description_ru: greek ? null : desc,
    source_lang: lang,
    language: lang,
    start_date: src.start_date,
    end_date: src.end_date || null,
    start_time: src.start_time || null,
    end_time: cleanEndTime({
      start_date: src.start_date,
      start_time: src.start_time,
      end_date: src.end_date,
      end_time: src.end_time,
    }),
    city: `${city}, Кипр`,
    // Санитайзер стоит В ТОЧКЕ СБОРКИ СТРОКИ (887): buildRow — единственный путь,
    // через который адрес попадает в базу из ЛЮБОГО источника Кипра. До этого он
    // применялся лишь в 3 местах-вызовах, а два пути (bz-афиши городов, сборщик
    // из полей src) писали «Cyprus, Cyprus» в обход. Здесь заглушка не пройдёт.
    address: cleanCardText(cardAddress([src.address || src.venue || ''], `${city}, Кипр`) || '') || null,
    lat,
    lng,
    category_id: cat,
    website: normWebsite(src.website),
    photos: src.photos || [],
    price: src.price ?? null,
    currency: cleanCurrency(src.currency),
    donation: false,
    country: 'cyprus',
    status: 'moderation',
  };
}

// ===== Источник 1: VisitCyprus (официальный календарь) =====
async function collectVisitCyprus(seen, budget, websites = new Set()) {
  const base = 'https://www.visitcyprus.com/wp-json/tribe/events/v1/events';
  const deadline = Date.now() + BUDGET.visitcyprus;
  let page = 1;
  let added = 0;
  console.log('Собираю: VisitCyprus (официальный календарь)...');
  // per_page=10: большие страницы (20/50) этот сервер отдаёт медленно и обрывает соединение
  while (page <= 20 && added < budget && Date.now() < deadline) {
    let data;
    try {
      data = await fetchJson(`${base}?per_page=10&page=${page}&start_date=${todayStr()}`, 90000);
    } catch (e) {
      console.error(`  VisitCyprus стр.${page}: ${e.message}`);
      break;
    }
    const events = data?.events || [];
    if (!events.length) break;
    for (const ev of events) {
      if (added >= budget) break;
      const title = decodeEntities(ev.title || '').trim();
      const start = String(ev.start_date || '').slice(0, 10);
      if (!title || !start) continue;
      if (seen.has(normKey(title, start))) {
        stats.skipped++;
        continue;
      }
      // Страховка по ССЫЛКЕ страницы: VisitCyprus держит старый слаг с годом («…-27-28-2-2026»)
      // при датах 2027, а правка заголовка карточки (год в названии) ломает ключ title|start_date —
      // без этой проверки тот же марафон вернулся бы второй карточкой (запуск 753).
      const pageUrl = eventWebsite(ev.website, ev.url);
      if (pageUrl && websites.has(String(pageUrl).trim())) {
        stats.skipped++;
        continue;
      }
      const v = ev.venue || {};
      const catNames = (ev.categories || []).map((c) => decodeEntities(c.name || '').toLowerCase());
      const category = catNames.map((n) => VC_CAT[n]).find(Boolean) || 'festival';
      const cost = parseCost(ev.cost);
      const photos = cleanPhotoList([ev.image?.url]);
      const row = await buildRow({
        title,
        description: stripHtml(ev.description),
        lang: 'en',
        start_date: start,
        end_date: ev.end_date ? String(ev.end_date).slice(0, 10) : null,
        start_time: ev.all_day ? null : cyHM(ev.start_date),
        end_time: ev.all_day ? null : cleanEndTime({ start_date: start, start_time: cyHM(ev.start_date), end_date: ev.end_date ? String(ev.end_date).slice(0, 10) : null, end_time: cyHM(ev.end_date) }),
        city: cityRu(v.city || '') || cityRu(`${v.venue || ''} ${v.address || ''}`) || '',
        cityEn: v.city || '',
        venue: [v.venue, v.address, v.zip].filter(Boolean).join(', '),
        address: cardAddress([v.venue, v.address, v.city]),
        website: pageUrl,
        photos,
        price: cost.price ?? null,
        currency: cleanCurrency(cost.currency),
        category,
        catHint: `Источник: официальный календарь VisitCyprus. Категории источника: ${catNames.join(', ') || 'нет'}`,
      });
      if (await save(row, seen)) added++;
    }
    if (page >= (data.total_pages || 1)) break;
    page++;
  }
  stats.visitcyprus = added;
  return added;
}

// ===== Источник 2: Cyprus Now (агрегатор, координаты площадок) =====
// Города обходим с квотой на каждый: у агрегатора по 40+ событий на город, и
// раньше общий лимит выбирали первые четыре города — восточная часть острова
// (Фамагуста, Ая-Напа, Протарас, Паралимни) не доходила до сбора вообще.
// Порядок — восточные первыми: они и есть цель (курортные зоны туристов).
const CYPRUSNOW_CITIES = ['famagusta', 'protaras', 'paralimni', 'larnaca', 'paphos', 'limassol', 'nicosia'];
// Глубина пагинации ленты по offset. limit=200 отдаёт только ПЕРВЫЕ 200 записей города,
// а хвост (события 27.10, 01.11, 29.11, 27.12 …) в них не попадает вовсе — из-за этого
// три прогона подряд Кипр добавлял 0, хотя лента не исчерпана (проверено 15.10.2026:
// offset=200/300/400 отдают записи, offset=600 — пусто).
const CYPRUSNOW_MAX_OFFSET = 600;

// Лента города целиком (limit=200 + хвост по offset).
async function loadCyprusNowFeed(citySlug, deadline) {
  let data;
  try {
    // limit=200: по умолчанию API отдаёт только 40 событий на город
    data = await fetchJson(`https://cyprusnow.app/api/events?city=${citySlug}&limit=200`, 90000);
  } catch (e) {
    console.error(`  Cyprus Now ${citySlug}: ${e.message}`);
    return [];
  }
  const events = data?.events || [];
  // Хвост ленты за первыми 200 записями города (пагинация по offset; проверено
  // 15.10.2026: offset=200/300/400 отдают записи, offset=600 — пусто). Без этого
  // события 27.10 … 27.12 в сбор не попадают вообще, и прогон рапортует «0 новых»,
  // хотя лента не исчерпана.
  for (let offset = 200; offset <= CYPRUSNOW_MAX_OFFSET && Date.now() < deadline; offset += 200) {
    let more;
    try {
      more = await fetchJson(`https://cyprusnow.app/api/events?city=${citySlug}&limit=200&offset=${offset}`, 90000);
    } catch (e) {
      console.error(`  Cyprus Now ${citySlug} (offset ${offset}): ${e.message}`);
      break;
    }
    const page = more?.events || [];
    events.push(...page);
    if (page.length < 200) break;
  }
  return events;
}

// Тип события и часы работы из СОБСТВЕННОЙ таксономии Cyprus Now (`taxonomy_shelves`:
// «culture/exhibitions» и т.п. + `opening_schedule`/`parent_schedule`). У 13 карточек
// выставок слота 16:30Z 26.12.2026 (Lost & Found ×9, ΔS ≥ 0 ×3, Sanctuary of Calliope)
// описание ленты пустое, LLM-классификатор по одному названию ставил meetup/lecture/tour,
// а LLM-судья честно отдавал unclear («название не говорит, что за событие») — карточки
// не выходили из очереди никогда. Описание собираем из фактов источника, не выдумываем.
const CN_SHELF_RU = {
  'culture/exhibitions': 'Выставка',
  'theatre/shows': 'Спектакль',
  'culture/theatre': 'Спектакль',
  'dance/shows': 'Танцевальный спектакль',
  'music/house': 'Музыкальный вечер (house / tech-house)',
  'nightlife/club-nights': 'Клубный вечер',
};
// Координаты площадки записи Cyprus Now. Верхнеуровневые `venue_lat`/`venue_lng` в ленте
// пусты у всех записей (27.12.2026), реальные числа лежат в `venue.lat`/`venue.lng`.
// Верхний уровень оставлен первым: если агрегатор его заполнит, он приоритетнее.
export function cnVenueCoords(ev) {
  const v = ev && typeof ev.venue === 'object' && ev.venue ? ev.venue : {};
  const pick = (...vals) => {
    for (const x of vals) {
      const n = parseFloat(x);
      if (Number.isFinite(n) && Math.abs(n) > 1) return n;
    }
    return NaN;
  };
  const lat = pick(ev?.venue_lat, v.lat);
  const lng = pick(ev?.venue_lng, v.lng);
  return { lat, lng };
}

export function cnSummaryText(ev, title = '') {
  const s = stripHtml(ev?.card_summary || '').trim();
  if (!s || s.length < 20) return '';
  const t = String(title || '').trim().toLowerCase();
  if (t && (s.toLowerCase() === t || t.startsWith(s.toLowerCase()))) return '';
  return s;
}

export function cnFactsDescription(ev) {
  if (!ev) return '';
  const shelves = Array.isArray(ev.taxonomy_shelves) ? ev.taxonomy_shelves.map(String) : [];
  const label = shelves.map((s) => CN_SHELF_RU[s]).find(Boolean);
  const sched = String(ev.opening_schedule || ev.parent_schedule || '').trim();
  const parts = [];
  if (label) parts.push(`${label}.`);
  if (sched) parts.push(`Часы работы: ${sched}.`);
  if (ev.is_free === true) parts.push('Вход свободный.');
  return parts.join(' ');
}

async function collectCyprusNow(seen, budget, websites = new Set(), venueCities = new Map()) {
  const deadline = Date.now() + BUDGET.cyprusnow;
  let added = 0;
  const feeds = new Map();
  const cursors = new Map();
  console.log('Собираю: Cyprus Now (агрегатор с координатами), квота на город адаптивная...');
  // Два прохода. Первый — гарантированная доля каждому городу (cityQuota), второй —
  // остаток бюджета тем городам, у кого лента не исчерпана. Один проход с фиксированной
  // долей 18 на город держал прогон на 59 карточках при backlog 134 (замер 916).
  outer: for (let pass = 0; pass < 2; pass++) {
  for (let idx = 0; idx < CYPRUSNOW_CITIES.length; idx++) {
    const citySlug = CYPRUSNOW_CITIES[idx];
    if (added >= budget || Date.now() > deadline) break outer;
    const quota = pass === 0 ? cityQuota(budget, added, CYPRUSNOW_CITIES.length - idx) : budget - added;
    if (quota <= 0) continue;
    let events = feeds.get(citySlug);
    if (!events) {
      events = await loadCyprusNowFeed(citySlug, deadline);
      feeds.set(citySlug, events);
    }
    let cityAdded = 0;
    let cursor = cursors.get(citySlug) || 0;
    for (; cursor < events.length; cursor++) {
      const ev = events[cursor];
      if (added >= budget || cityAdded >= quota || Date.now() > deadline) break;
      const title = decodeEntities(ev.title || ev.name || '').trim();
      const start = cyDate(ev.start_at || ev.start_date);
      if (!title || !start) continue;
      if (seen.has(normKey(title, start))) {
        stats.skipped++;
        continue;
      }
      // Ссылка на страницу источника. Ту же страницу агрегатор правит (заголовок,
      // время) — ключ title|start_date такую правку не ловит, и событие вставляется
      // второй карточкой на карту (карточка «Street Food & Art festival» 10.10.2026:
      // одна и та же страница, заголовок источника изменён, адреса разные — штатный
      // дедуп её не видит). Поэтому уже разобранную страницу повторно не берём.
      const pageUrl = ev.url || (ev.slug ? `https://cyprusnow.app/event/${ev.slug}` : null);
      // Запись ленты без слага и без url даёт карточку БЕЗ ссылки источника: проверять
      // её потом нечем (страница не находится, запись из ленты уходит — так появилась
      // ca50fa0e «The One MOM Show», чья страница сейчас 404). Такую запись не берём.
      if (!pageUrl) {
        console.log(`  [без ссылки источника] пропускаю: ${title.slice(0, 60)}`);
        stats.skipped++;
        continue;
      }
      if (websites.has(String(pageUrl).trim())) {
        stats.skipped++;
        continue;
      }
      // Вторая запись ленты на УЖЕ собранное событие (другой слаг + другое
      // название + своя дата): ключ и множество website её не ловят, а на карте
      // получается «одно событие, две карточки» — поэтому список известных
      // дублей ленты (cy-duplicate-pages.mjs) отсекается явно.
      const dup = pageUrl ? cnDuplicateOf(pageUrl) : null;
      if (dup) {
        console.log(`  [страница-дубль CN] пропускаю ${pageUrl} — уже собрано как ${dup.keep}`);
        stats.skipped++;
        continue;
      }
      // Координаты площадки у Cyprus Now лежат в ОБЪЕКТЕ `venue` (venue.lat/venue.lng), а
      // верхнеуровневые `venue_lat`/`venue_lng` пусты у ВСЕХ записей ленты (замер 27.12.2026:
      // срез nicosia 200 записей — venue_lat заполнен у 0, venue.lat у 199). Сборщик читал
      // только верхний уровень ⇒ координаты терялись, карточка шла на геокодер адреса, а
      // при его пустом ответе — на центроид города (так `1bc4a61e` встала на центроид Никосии).
      const { lat, lng } = cnVenueCoords(ev);
      const priceNum = parseFloat(ev.price ?? ev.ticket_price);
      // У части событий источник не даёт площадку вообще (venue_name/venue_lat = null) —
      // такие карточки раньше уходили в ленту с пустым адресом. Пишем честный адрес
      // уровня города (он же в поле city), а не выдуманную улицу.
      const cityNm = cityRu(ev.city || citySlug) || citySlug;
      // «Limassol, Cypus» (опечатка ленты) — это имя города, а не площадка: в адрес не пишем.
      const venueRaw = ev.venue_name || ev.venue?.name || '';
      const venueName = isCityOnlyVenue(venueRaw) ? '' : venueRaw;
      const venueAddr = ev.venue_address || ev.address || venueName;
      // Метка города одной площадки у агрегатора плавает (Fyti Village Square:
      // «Paphos»/«Polis», Castle Club: «famagusta»/«ayia-napa») — фильтр по
      // городу на карте расщепляется. Арбитр — реестр уже собранных карточек
      // той же площадки (venue-city.mjs); округ тут не помогает: Полис и Пафос
      // в одном округе, а Ая-Напа законно лежит в округе Фамагуста.
      const vLat = Number.isFinite(lat) && Math.abs(lat) > 1 ? lat : null;
      const vLng = Number.isFinite(lng) && Math.abs(lng) > 1 ? lng : null;
      const byVenue = cityForVenue(
        { address: venueAddr, lat: vLat, lng: vLng },
        venueCities,
        vLat != null ? (districtOf(vLat, vLng) || districtNear(vLat, vLng)) : null,
      );
      const cityFinal = byVenue || cityNm;
      if (byVenue && byVenue !== cityNm) {
        console.log(`  [city по площадке] «${cityNm}» -> «${byVenue}»: ${title.slice(0, 50)}`);
      }
      // Источник может назвать ОКРУГ вместо городка: Cyprus Now пишет city «Famagusta»
      // событиям Ая-Напы/Протараса/Паралимни, и фильтр по городу на карте расщепляется
      // (Ая-Напа 29 живых карточек против 20 «Фамагуста», run 269). Если точка лежит внутри
      // ГОРОДКА того же округа — берём городок по точке (правило snapDistrictLabel, порог
      // TOWN_SNAP_KM = 3 км, юнит dot-town-snap-check.mjs). Метку-городок и координаты не трогаем.
      let cityOut = cityFinal;
      const citySnapped = snapDistrictLabel(cityFinal, vLat, vLng);
      if (citySnapped !== cityFinal) {
        console.log(`  [city по точке вместо округа] «${cityFinal}» -> «${citySnapped}»: ${title.slice(0, 50)}`);
        cityOut = citySnapped;
      }
      // Геометрия не всегда достаёт: Ayia Napa Marina лежит в 5.3 км от центра Ая-Напы
      // (порог 3 км), а имя площадки прямо называет городок. Реестр площадок тут тоже
      // не арбитр: он голосует большинством, и 7 дефектных карточек перевешивают 2 верных.
      const cityByName = townFromName(cityOut, `${venueName} ${venueAddr}`);
      if (cityByName !== cityOut) {
        console.log(`  [city по имени площадки] «${cityOut}» -> «${cityByName}»: ${title.slice(0, 50)}`);
        cityOut = cityByName;
      }
      const cyStart = cyHM(ev.start_at);
      const cyEnd = cyHM(ev.end_at);
      // Многодневность Cyprus Now помечает полем multiDay (снято 15.12.2026: 173 записи
      // трёх срезов — у всех 46 записей с end_at на следующие сутки multiDay есть, без
      // multiDay таких 0). Без multiDay end_at другого дня — заглушка конца суток
      // агрегатора: Historic Limassol Walk ×4 (16.12 23:00→17.12 без end_time) тянет
      // end_date +1, хотя запись ленты живёт одним днём. Тогда end_date не ставим.
      const cyEndRaw = ev.end_at ? cyDate(ev.end_at) : null;
      const cyEndDate = cyEndRaw && cyEndRaw > start && !ev.multiDay ? null : cyEndRaw;
      // Окончание-брак (раньше начала в тот же день ИЛИ равно началу — нулевая длительность ленты)
      // снимает cleanEndTime ниже: иначе карточка печатает «20:30–19:00» / «20:00–20:00».
      const row = await buildRow({
        title,
        description: stripHtml(ev.description || ev.excerpt || '') || cnSummaryText(ev, title) || cnFactsDescription(ev),
        lang: 'en',
        start_date: start,
        end_date: cyEndDate,
        start_time: cyStart,
        // Равенство времён (start_at == end_at у нулевой длительности ленты) — тоже брак:
        // карточка печатала «20:00–20:00». cleanEndTime покрывает и это, и badEnd, и ночной переход.
        end_time: cyEndDate ? cleanEndTime({ start_date: start, start_time: cyStart, end_date: cyEndDate, end_time: cyEnd }) : null,
        city: cityOut,
        cityEn: ev.city || citySlug,
        venue: venueName,
        address: cardAddress([ev.venue_address || ev.address || venueName], `${cityOut}, Кипр`),
        lat: Number.isFinite(lat) ? lat : null,
        lng: Number.isFinite(lng) ? lng : null,
        website: pageUrl,
        photos: await cnPhotosFor(ev, pageUrl),
        price: Number.isFinite(priceNum) ? priceNum : null,
        currency: Number.isFinite(priceNum) ? 'eur' : null,
        category: 'festival',
        catHint: `Источник: агрегатор Cyprus Now, город ${citySlug}. Тип: ${ev.category || ev.type || 'не указан'}; раздел: ${(Array.isArray(ev.taxonomy_shelves) ? ev.taxonomy_shelves : []).join(', ') || 'не указан'}`,
      });
      if (await save(row, seen, { seriesCount: Number(ev.series_count) || 0 })) {
        added++;
        cityAdded++;
        // Страница только что собранного события помечается разобранной СРАЗУ: без этого
        // вторая запись ленты с тем же url, но ДРУГИМ названием (агрегатор держит такие пары,
        // напр. «3 Years Birthday» ↔ «Picnic – 3 Years Celebration») проходит мимо проверки
        // websites и вставляет вторую карточку в том же прогоне.
        websites.add(String(pageUrl).trim());
      }
    }
    cursors.set(citySlug, cursor);
    if (pass === 0 || cityAdded > 0) {
      console.log(`  ${citySlug}: в ленте ${events.length}, квота ${quota}, добавлено ${cityAdded}`);
    }
  }
  }
  // Дедлайн обрывает проход МОЛЧА (цикл просто выходит) — без этой строки в логе
  // «добавлено N» выглядит как исчерпание ленты, а не как обрезанный по времени прогон.
  const cutByTime = Date.now() > deadline;
  if (cutByTime) {
    console.log(`  [дедлайн] Cyprus Now остановлен по бюджету времени: добавлено ${added}, проход оборван — остаток доберёт следующий прогон`);
  }
  stats.cyprusnow = added;
  return added;
}

// ===== Источник 3: Cyprus.BZ (русскоязычная афиша, JSON-LD) =====
// Страница ТУРА bz держит один родительский Event с интервалом «первая дата → последняя»
// и вложенным `subEvent[]` — по одному на ночь/город (23.12.2026: `/ru/event/4204`
// Николсия 10.02 + Лимасол 11.02 → карточка «2 дня в Никосии»). Если вложенные Event
// расходятся по ГОРОДАМ, это тур: берём самую раннюю ночь (остальные приходят своими
// страницами/записями CN), интервал не тянем. Вложенные в ОДНОМ городе (многодневный
// фестиваль) — оставляем родителя с интервалом, иначе потеряем дни.
function bzSubEventCity(ev) {
  const loc = Array.isArray(ev.location) ? ev.location[0] : (ev.location || {});
  const ad = Array.isArray(loc.address) ? loc.address[0] : (loc.address || {});
  return String(ad.addressLocality || '').toLowerCase().trim();
}
function jsonLdEvents(html) {
  const out = [];
  const re = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    let parsed;
    try {
      parsed = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const stack = [parsed];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...node);
      else if (node && typeof node === 'object') {
        if (node['@type'] === 'Event') {
          const subs = (Array.isArray(node.subEvent) ? node.subEvent : node.subEvent ? [node.subEvent] : [])
            .filter((s) => s && s['@type'] === 'Event');
          const cities = new Set(subs.map(bzSubEventCity).filter(Boolean));
          const sortedSubs = subs.slice().sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
          const earliest = sortedSubs[0];
          const subDays = sortedSubs.map((s) => String(s.startDate || '').slice(0, 10));
          const allConsecutive = subDays.every((d, i) => i === 0 || (Date.parse(d) - Date.parse(subDays[i - 1])) === 86400000);
          // Все subEvent в ОДИН день (несколько сеансов) — это не серия разных дат: оставляем
          // родителя (его окно и есть «сеансы с первого по последний в этот день»), иначе
          // терялись вечерние показы (лог 25.12: 5 сеансов 26.12 → брался один 09:15).
          const sameDay = new Set(subDays).size === 1;
          // 27.12.2026 (0c60cc15 «Вера и идентичность», bz 3b17): у ВЫСТАВКИ-интервала
          // родитель 13.10.2026→09.04.2027, а subEvent — служебные даты: два «до открытия»
          // (09.10, 10.10 со временем) и ГОЛАЯ дата закрытия «2027-04-09» (без времени).
          // Ветка «серия» брала их как показы ⇒ карточка-однодневка 09.04 без времени.
          // Признак: у родителя интервал > 1 дня, есть голая дата (нет ЧЧ:ММ) и все
          // timed-subEvent лежат РАНЬШЕ начала интервала ⇒ это не расписание показов, берём родителя.
          const bareSubs = subs.filter((s) => !/\d{2}:\d{2}/.test(String(s.startDate || '')));
          const timedSubs = subs.filter((s) => /\d{2}:\d{2}/.test(String(s.startDate || '')));
          const parentDays = node.startDate && node.endDate
            ? (Date.parse(node.endDate) - Date.parse(node.startDate)) / 86400000 : 0;
          const parentDay = String(node.startDate || '').slice(0, 10);
          const bareInterval = subs.length > 1 && bareSubs.length > 0 && parentDays > 1
            && timedSubs.every((s) => String(s.startDate || '').slice(0, 10) < parentDay);
          if (bareInterval) {
            console.log(`  [bz-голые-даты] ${subs.length} subEvent (${bareSubs.length} без времени) при интервале родителя ${parentDays.toFixed(0)} дн. — берём родителя`);
            out.push(node);
          } else if (subs.length > 1 && cities.size > 1) {
            console.log(`  [bz-тур] страница несёт ${subs.length} ночи в ${cities.size} городах — берём первую (${earliest.startDate || '?'})`);
            out.push(earliest);
          } else if (subs.length > 1 && !allConsecutive && !sameDay) {
            // Один город, даты НЕ подряд (кейс 420c: 26.12 и 02.01) — это не многодневный
            // фестиваль и не прогон: родитель печатал недельный интервал на одну ночь.
            // 1783: раньше брали ТОЛЬКО первый вечер, а страница после первой вставки
            // попадает в множество `websites` и больше не читается — остальные даты
            // серии не доезжали до карты НИКОГДА (bz 3777 «Как Гринч украл Рождество»
            // 13.12…06.01 и «CBC Business Dinner» 22.01…26.03 — живых карточек 0).
            // Теперь каждый вечер — отдельной карточкой (ключ дедупа title|start_date
            // разводит их по датам; уже собранные даты отсеются по `seen`).
            const picked = sortedSubs.slice(0, 6);
            console.log(`  [bz-серия] ${subs.length} вечера в одном городе на разные даты (${subDays.join(', ')}) — берём ${picked.length} отдельными карточками`);
            for (const s of picked) {
              if (!s.name && node.name) s.name = node.name;
              out.push(s);
            }
          } else {
            if (subs.length > 1 && sameDay) console.log(`  [bz-сеансы] ${subs.length} сеанса в один день (${subDays[0]}) — берём родителя`);
            out.push(node);
          }
        } else stack.push(...Object.values(node));
      }
    }
  }
  return out;
}

// Координаты площадки Cyprus.BZ. У страницы события гео часто НЕТ, и пин уезжал
// на центровую константу города (класс «фолбэк-пин», лечили постфактум 7 запусков).
// Страница события ссылается на страницу ПЛОЩАДКИ /ru/venue/<слаг>, в её JSON-LD
// лежат latitude/longitude — берём точку оттуда.
const BZ_VENUE_GEO = new Map(); // слаг площадки -> {lat,lng} | null
const CY_BBOX = { latMin: 34.4, latMax: 35.85, lngMin: 32.0, lngMax: 34.75 };
function cyBboxOk(lat, lng) {
  return (
    Number.isFinite(lat) && Number.isFinite(lng)
    && lat > CY_BBOX.latMin && lat < CY_BBOX.latMax
    && lng > CY_BBOX.lngMin && lng < CY_BBOX.lngMax
  );
}
// Токены слага, которые ничего не говорят о площадке (город/тип заведения): по ним
// нельзя принять чужой слаг за свой.
const BZ_VENUE_STOP = new Set([
  'venue', 'place', 'hall', 'square', 'center', 'centre', 'theatre', 'theater', 'hotel', 'club',
  'room', 'street', 'area', 'beach', 'park', 'restaurant', 'cafe', 'house', 'music', 'live',
  'nicosia', 'limassol', 'larnaca', 'paphos', 'ayia', 'napa', 'paralimni', 'protaras', 'famagusta',
  'cyprus', 'events', 'event', 'night', 'party',
]);
const BZ_CYR2LAT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k',
  л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
function bzLatin(s) {
  return String(s || '').toLowerCase().replace(/[а-яё]/g, (c) => BZ_CYR2LAT[c] ?? c);
}
// Токены латинского слага и кириллического имени расходятся на транслитерации
// («Дасти Манки» → dasti/manki vs dusty/munky): близкие по Левенштейну считаем одним словом.
function bzNearToken(a, b) {
  const x = String(a || ''), y = String(b || '');
  if (Math.min(x.length, y.length) < 5 || Math.abs(x.length - y.length) > 2) return false;
  const d = [];
  for (let i = 0; i <= x.length; i++) d[i] = [i];
  for (let j = 0; j <= y.length; j++) d[0][j] = j;
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
  }
  return d[x.length][y.length] <= 2;
}
// Слаг площадки из «своей» части страницы bz. Ссылки /venue/<слаг> лежат и в блоке
// «Похожие» (ЧУЖИЕ события): у события без своей площадки первый попавшийся слаг — соседа,
// и пин уезжал в другой город (30.12.2026, bz 4258 Saura Villa → club-teez-nicosia →
// Никосия/Club Teez вместо Лимасола). Поэтому: (1) искать только ДО блока «Похожие»;
// (2) слаг обязан совпасть по содержательному токену с названием площадки (если имя есть).
export function bzVenueSlug(html, venueName = '') {
  const s = String(html || '');
  const cut = s.search(/Похожие события|Похожие|Similar events|Παρόμοια/i);
  const head = cut > 0 ? s.slice(0, cut) : s;
  const nameTokens = bzLatin(venueName).split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  const own = nameTokens.filter((t) => !BZ_VENUE_STOP.has(t));
  for (const m of head.matchAll(/\/venue\/([a-z0-9_-]+)/gi)) {
    const slug = m[1].toLowerCase();
    if (!own.length) return slug;
    const toks = slug.split(/[_-]+/).filter((t) => t.length >= 4 && !BZ_VENUE_STOP.has(t));
    const hit = toks.some((t) => own.some((n) => n === t
      || (n.length >= 4 && t.startsWith(n.slice(0, 4)))
      || (t.length >= 4 && n.startsWith(t.slice(0, 4)))
      || bzNearToken(n, t)));
    if (hit) return slug;
  }
  return null;
}
async function bzVenueGeo(html, pageUrl = '', venueName = '') {
  let slug = bzVenueSlug(html, venueName);
  // Ссылка на площадку в разметке bz лежит НИЖЕ первых 25 КБ (проверено 22.10.2026:
  // /event/35c7 — байт 34735). head-срез её не видит, поэтому при промахе дочитываем
  // страницу целиком — иначе пин молча падал на центровую константу города.
  if (!slug && pageUrl) {
    try {
      const full = await fetchPartial(pageUrl, 150000);
      slug = bzVenueSlug(full, venueName);
    } catch { /* ниже вернём null */ }
  }
  if (!slug) return null;
  return bzVenuePageGeo(slug);
}
// Точка площадки по слагу: JSON-LD её страницы bz. Кэш на прогон.
async function bzVenuePageGeo(slug) {
  if (!slug) return null;
  if (BZ_VENUE_GEO.has(slug)) return BZ_VENUE_GEO.get(slug);
  let out = null;
  try {
    const page = await fetchPartial(`https://cyprus.bz/ru/venue/${slug}`, 25000);
    const lat = Number((page.match(/"latitude"\s*:\s*(-?\d+(?:\.\d+)?)/) || [])[1]);
    const lng = Number((page.match(/"longitude"\s*:\s*(-?\d+(?:\.\d+)?)/) || [])[1]);
    // Питфол 13.12.2026: страница площадки bz иногда отдаёт ЗАГЛУШКУ `latitude: 35, longitude: 33`
    // (проверено живьём на /venue/sacred-garden-cyprus при верном адресе «10, Beach Walking St,
    // Pyrgos, Limassol») — грубая точка проходит cyBboxOk и уводит пин в поле за 37 км
    // (карточка 1c7bf184 «Woofer Weekend — издание Dayborn»). Грубые пины отбрасываем как и в buildCard.
    if (cyBboxOk(lat, lng) && !isCoarsePin(lat, lng)) out = { lat, lng };
    // Точка за пределами острова (тур/площадка в Греции или Турции) — метку «<город>, Кипр»
    // с такой точкой ставить нельзя; молчаливый фолбэк на центр города скрывал бы класс,
    // поэтому случай печатается в лог (тот же приём, что страж `[вне-бали]` у Бали, 1541).
    else if (Number.isFinite(lat) && Number.isFinite(lng) && !cyBboxOk(lat, lng)) {
      console.log(`  [вне-кипра] площадка ${slug}: ${lat},${lng}`);
    }
  } catch (e) {
    console.error(`  Cyprus.BZ площадка ${slug}: ${e.message}`);
  }
  BZ_VENUE_GEO.set(slug, out);
  return out;
}

// ===== Кэш «страниц вне окна» Cyprus.BZ (27.12.2026) =====
// Страница, у которой ВСЕ даты вне окна (прошлое / дальше горизонта), в `websites`
// не попадает и читается ЗАНОВО каждый прогон. Замер 52058066185 (27.12): 1125 таких
// страниц съели весь 8-минутный бюджет — «просмотрено страниц 22, добавлено 2».
// Пока lastmod страницы не изменился (и запись моложе TTL), она та же — не читаем.
// Хранилище: app_settings.bz_stale_pages = JSON { 'cyprus.bz/event/<id>': '<lastmod>|<дата>' }.
const BZ_STALE_KEY = 'bz_stale_pages';
const BZ_STALE_MAX = 5000;
const BZ_STALE_TTL_DAYS = 14;
function bzStaleEntry(lastmod, nowMs = Date.now()) {
  return `${lastmod || ''}|${new Date(nowMs).toISOString().slice(0, 10)}`;
}
/** Запись кэша «вне окна» ещё действительна (тот же lastmod, моложе TTL)? */
function bzStaleHit(entry, lastmod, nowMs = Date.now()) {
  if (!entry || typeof entry !== 'string') return false;
  const [lm, dt] = entry.split('|');
  if (!lm || lm !== (lastmod || '')) return false;
  const t = Date.parse(dt || '');
  if (!Number.isFinite(t)) return false;
  return (nowMs - t) / 86400000 <= BZ_STALE_TTL_DAYS + 1; // дата без времени — сутки запаса
}
async function loadBzStale() {
  if (!db) return {};
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', BZ_STALE_KEY).maybeSingle();
    if (error) throw error;
    const raw = data?.value;
    const obj = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    console.log(`  [bz-stale] кэш «вне окна» не прочитан: ${e.message}`);
    return {};
  }
}
async function saveBzStale(map) {
  if (!db || DRY_RUN) return;
  try {
    const keys = Object.keys(map);
    if (keys.length > BZ_STALE_MAX) for (const k of keys.slice(0, keys.length - BZ_STALE_MAX)) delete map[k];
    const { error } = await db.from('app_settings')
      .upsert({ key: BZ_STALE_KEY, value: JSON.stringify(map) }, { onConflict: 'key' });
    if (error) throw error;
    console.log(`  [bz-stale] кэш «вне окна» сохранён: записей ${Object.keys(map).length}`);
  } catch (e) {
    console.log(`  [bz-stale] кэш «вне окна» не сохранён: ${e.message}`);
  }
}

async function collectCyprusBz(seen, budget, websites = new Set(), bzPages = new Set(), bzSeriesPages = new Set()) {
  let added = 0;
  const deadline = Date.now() + BUDGET.cyprusbz;
  console.log('Собираю: Cyprus.BZ (русскоязычная афиша)...');
  // Сайт отдаёт большие XML/HTML медленно: сначала русская карта сайта,
  // если не отдалась — английская (там те же события, ссылки /event/...).
  let sitemap = null;
  for (const name of ['sitemap-events-ru-1.xml', 'sitemap-events-1.xml']) {
    try {
      sitemap = await fetchPartial(`https://cyprus.bz/${name}`, 120000);
      break;
    } catch (e) {
      console.error(`  Cyprus.BZ ${name}: ${e.message}`);
    }
  }
  if (!sitemap) return 0;
  const thisYear = new Date().getFullYear();
  const items = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)]
    .map((m) => ({ url: m[1].trim(), lastmod: (m[2] || '').trim() }))
    .filter(({ url: u }) => /\/event\//.test(u) && !/[?<]/.test(u))
    // в slug последним числом стоит год: события прошлых лет пропускаем
    .filter(({ url: u }) => {
      const year = Number((u.match(/-(20\d{2})$/) || [])[1]);
      return !year || year >= thisYear;
    })
    // Свежие страницы — первыми: lastmod у новой афиши равен дате её появления,
    // а у прошедших событий он июньский/июльский. Без сортировки срез из 150 страниц
    // попадал в глухой хвост карты сайта (прошедшие события) и давал +0.
    .sort((a, b) => (a.lastmod < b.lastmod ? 1 : a.lastmod > b.lastmod ? -1 : 0));
  // Свежая секция и хвост вращаются отдельно: страницы, которые не дали события
  // (прошедшие даты), в `websites` не попадают и скачиваются заново каждый прогон,
  // поэтому обход обязан сначала идти по свежим, а старый хвост — только после них.
  const freshCut = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const fresh = items.filter((i) => i.lastmod >= freshCut).map((i) => i.url);
  const rest = items.filter((i) => i.lastmod < freshCut).map((i) => i.url);
  // Перечитываем ТОЛЬКО активные страницы-серии (lastmod свежий) — старые серии
  // с прошедшими датами остаются под page-skip и время бюджета не едят.
  // lastmod по КАНОНИЧЕСКОЙ странице: кэш «вне окна» сравнивает lastmod, а не URL
  // (ru- и en-версии одной страницы — одна запись).
  const lastmodByCanon = new Map();
  for (const i of items) {
    const c = canonBzPage(i.url);
    if (!c) continue;
    if (i.lastmod > (lastmodByCanon.get(c) || '')) lastmodByCanon.set(c, i.lastmod);
  }
  const staleMap = await loadBzStale();
  let staleCachedSkip = 0;
  let staleDirty = false;
  const freshCanons = new Set(fresh.map((u) => canonBzPage(u)).filter(Boolean));
  const seriesToRead = new Set([...bzSeriesPages].filter((pg) => freshCanons.has(pg)));
  if (seriesToRead.size) console.log(`  [bz-серия-перечитка] страниц-серий в свежей секции: ${seriesToRead.size}`);
  console.log(`  страниц событий в sitemap: ${items.length} (свежих ${fresh.length})`);
  const bzSkip = Number(process.env.BZ_SITEMAP_SKIP || 0)
    || Math.floor(Date.now() / 86400000) * 150;
  const rotate = (arr) => {
    if (!arr.length) return arr;
    const k = bzSkip % arr.length;
    return arr.slice(k).concat(arr.slice(0, k));
  };
  // Голова свежей секции (самые новые афиши) идёт ВСЕГДА и без сдвига: собранные
  // страницы пропускаются бесплатно, а новая афиша попадает на карту в тот же прогон.
  const HEAD = 90;
  const queue = fresh.slice(0, HEAD)
    .concat(rotate(fresh.slice(HEAD)))
    .concat(rotate(rest));
  if (bzSkip > 0) console.log(`  Cyprus.BZ: обход с позиции ${bzSkip % Math.max(fresh.length - HEAD, 1)} (хвост свежей секции)`);
  let fails = 0;
  let scanned = 0;
  // scanned на момент последнего добавления: обрыв считаем по СЕРИИ страниц без
  // добавлений (-1 = добавлений ещё не было, серия считается от начала прохода).
  let lastAddScanned = -1;
  // Страховка от нулевой отдачи: 05.11 прочитано 253 страницы за 8 мин и добавлено 0,
  // 08.11 — 201 страница и 0 (после фаз Cyprus Now и афиш городов в sitemap-хвосте
  // не остаётся ничего нового). Продолжать обход — чистые минуты в пустоту, поэтому
  // после ZERO_YIELD_STOP прочитанных страниц без единого добавления проход
  // обрывается; позиция обхода и так ходит по кругу (bzSkip по дню), так что
  // глубокие страницы достаются следующим прогонам.
  const ZERO_YIELD_STOP = Number(process.env.BZ_ZERO_YIELD_STOP || 80);
  let zeroYieldStop = false;
  let stalePages = 0; // страниц, у которых все даты вне окна (бюджет нулевой отдачи не тратят)
  let venueLookups = 0; // запросов страниц площадок за прогон (каждая ~1-3 с)
  const MAX_VENUE_LOOKUPS = 30;
  for (const url of queue) {
    if (added >= budget || Date.now() > deadline || fails >= 8) break;
    const sinceAdd = lastAddScanned < 0 ? scanned : scanned - lastAddScanned;
    if (sinceAdd >= ZERO_YIELD_STOP) { zeroYieldStop = true; break; }
    // Кэш «вне окна»: страница уже признана протухшей, и её lastmod не изменился —
    // не тратим на неё ни секунды бюджета (1125 таких съедали все 8 минут).
    const canonUrl = canonBzPage(url);
    if (canonUrl && bzStaleHit(staleMap[canonUrl], lastmodByCanon.get(canonUrl) || '')) {
      staleCachedSkip++;
      continue;
    }
    if (bzPageSkip(url, websites, bzPages, seriesToRead)) {
      stats.skipped++;
      if (canonBzPage(url) && bzPages.has(canonBzPage(url))) stats.bzDup++;
      continue; // страница уже разобрана в прошлых запусках — не тратим на неё время
    }
    scanned++;
    let evs = [];
    let pageUrl = url;
    let html = null;
    try {
      html = await fetchPartial(url, 25000);
      if (lastFetchUrl && lastFetchUrl !== url) pageUrl = lastFetchUrl;
      // Страница-серия bz отдаёт НЕСКОЛЬКО Event (1783) — обрабатываем все, а не первый:
      // иначе остальные даты серии терялись навсегда (страница уходит в `websites`).
      evs = jsonLdEvents(html).slice(0, 6);
      // Страница, у которой ВСЕ даты вне окна (прошлое / дальше горизонта), в
      // `websites` не попадает и читается снова каждый прогон. Такие страницы
      // не доказывают, что хвост афиши пуст, поэтому бюджет «нулевой отдачи»
      // они не съедают (без этого голова свежей секции = ровно 80 страниц
      // прошедших событий давала обрыв `просмотрено 80, добавлено 0` и до
      // ротации хвоста дело не доходило никогда).
      const inWindow = evs.some((ev) => {
        const d = cyDate(ev.startDate);
        return d && d >= todayStr() && d <= horizonStr();
      });
      if (evs.length && !inWindow) {
        stalePages++;
        scanned--;
        const lm = canonUrl ? (lastmodByCanon.get(canonUrl) || '') : '';
        if (canonUrl && lm && !bzStaleHit(staleMap[canonUrl], lm)) {
          staleMap[canonUrl] = bzStaleEntry(lm);
          staleDirty = true;
        }
        continue;
      }
    } catch (e) {
      console.error(`  ${url.slice(-40)}: ${e.message}`);
      fails++;
      continue;
    }
    fails = 0;
    // Источник слил страницу в другую (301): если каноническая уже в базе — это
    // та же карточка, вставлять копию нельзя (иначе на карте две метки одного события).
    if (pageUrl !== url && bzPageSkip(pageUrl, websites, bzPages, seriesToRead)) {
      stats.skipped++;
      stats.bzDup++;
      continue;
    }
    await new Promise((r) => setTimeout(r, 400)); // вежливая пауза между страницами
    if (!evs.length) continue;
    for (const ev of evs) {
    const title = decodeEntities(ev.name || '').trim();
    const start = cyDate(ev.startDate);
    if (!title || !start) continue;
    if (seen.has(normKey(title, start))) {
      stats.skipped++;
      continue;
    }
    const loc = ev.location || {};
    const addrLoc = loc.address?.addressLocality || '';
    const place = loc.name || '';
    if (bzCountryOnlyLocation(loc)) {
      console.log(`  [bz-страна] ${title.slice(0, 40)}: место «${place || addrLoc}» — серия без площадки, пропуск`);
      stats.skipped++;
      continue;
    }
    const bzCity = townFromName(
      cityRu(addrLoc) || cityRu(`${place} ${url}`),
      `${place} ${addrLoc} ${ev.url || pageUrl || ''}`,
    );
    // Гео площадки: 1) geo в JSON-LD события, 2) страница площадки /ru/venue/<слаг>.
    // Без этого пин уезжал на центровую константу города (адрес площадку называет).
    const geo = loc.geo || {};
    let placeGeo = null;
    const geoLat = parseFloat(geo.latitude);
    const geoLng = parseFloat(geo.longitude);
    if (cyBboxOk(geoLat, geoLng)) {
      placeGeo = { lat: geoLat, lng: geoLng };
    } else if (Number.isFinite(geoLat) && Number.isFinite(geoLng)) {
      console.log(`  [вне-кипра] ${title.slice(0, 40)}: ${geoLat},${geoLng}`);
    }
    if (!placeGeo && place && venueLookups < MAX_VENUE_LOOKUPS && Date.now() < deadline) {
      venueLookups++;
      placeGeo = await bzVenueGeo(html, pageUrl, place);
      if (placeGeo) console.log(`  [гео площадки] ${placeGeo.lat},${placeGeo.lng}: ${title.slice(0, 40)}`);
    }
    const photos = cleanPhotoList(
      (Array.isArray(ev.image) ? ev.image : [ev.image]).map((i) => (typeof i === 'string' ? i : i?.url)),
    ).slice(0, 3);
    const row = await buildRow({
      title,
      description: stripHtml(ev.description || ''),
      lang: 'ru',
      start_date: start,
      end_date: ev.endDate ? cyDate(ev.endDate) : null,
      start_time: cyHM(ev.startDate),
      end_time: cleanEndTime({ start_date: start, start_time: cyHM(ev.startDate), end_date: ev.endDate ? cyDate(ev.endDate) : null, end_time: cyHM(ev.endDate) }),
      city: bzCity,
      cityEn: addrLoc || '',
      venue: place,
      lat: placeGeo ? placeGeo.lat : undefined,
      lng: placeGeo ? placeGeo.lng : undefined,
      address: cardAddress([place, addrLoc], bzCity),
      website: ev.url || pageUrl,
      photos,
      category: 'festival',
      catHint: `Источник: афиша Cyprus.BZ (русскоязычная), место: ${place}, ${addrLoc}`,
    });
    // Источник русскоязычный: языком считаем 'ru', но греческий заголовок
    // (он уже определён по письменности) не перекрываем.
    if (row.source_lang !== 'el') {
      row.source_lang = 'ru';
      row.language = 'ru';
    }
    if (await save(row, seen)) {
      added++;
      lastAddScanned = scanned;
      const pg = canonBzPage(row.website);
      if (pg) bzPages.add(pg);
    }
    } // for (const ev of evs)
  }
  console.log(
    `  Cyprus.BZ: просмотрено страниц ${scanned}, добавлено ${added}`
    + (Date.now() > deadline ? ' (бюджет времени источника исчерпан)' : '')
    + (zeroYieldStop ? ` (обрыв: ${scanned} страниц подряд без единого добавления)` : '')
    + (fails >= 8 ? ' (сервер перестал отвечать)' : '')
    + (stalePages ? `, страниц вне окна ${stalePages}` : '')
    + (staleCachedSkip ? `, по кэшу вне окна пропущено ${staleCachedSkip}` : ''),
  );
  // Чистим записи страниц, которых уже нет в карте сайта, и сохраняем кэш «вне окна».
  for (const k of Object.keys(staleMap)) {
    if (!lastmodByCanon.has(k)) { delete staleMap[k]; staleDirty = true; }
  }
  if (staleDirty) await saveBzStale(staleMap);
  stats.cyprusbz = added;
  return added;
}

// ===== Источник 4: Cyprus.BZ — афиши городов (Восточный Кипр) =====
// Городские страницы /events/<город> отдают ближайшие события готовым JSON-LD
// (schema.org/Event): одна страница = ~5 событий, скачивать каждую карточку
// (30–60 с) не нужно. Так добираем Восточный Кипр, который в общей карте сайта
// лежит глубоко и до него не доходит бюджет sitemap-обхода.
const BZ_CITY_PAGES = [
  ['ayia-napa', 'Ая-Напа'],
  ['protaras', 'Протарас'],
  ['paralimni', 'Паралимни'],
  ['famagusta', 'Фамагуста'],
];

// Афиша города bz (/events/<город>): в JSON-LD списка geo НЕТ, поэтому все карточки
// оттуда садились на центровую константу города (класс 31.12.2026: «Queen of Soul & Motown»,
// Octagon в 7.8 км от Фамагусты). Зато HTML карточки списка несёт ссылку на СВОЮ площадку
// (`<h3>название</h3><p data-public-event-card-location="true">…<a href="/venue/<слаг>">`),
// а в JSON-LD страницы площадки лежат latitude/longitude. Возвращает Map(название → слаг).
function bzCityVenueSlugs(html) {
  const out = new Map();
  const s = String(html || '');
  const re = /<h3[^>]*>([\s\S]*?)<\/h3>\s*<p[^>]*data-public-event-card-location="true"[^>]*>([\s\S]*?)<\/p>/gi;
  for (const m of s.matchAll(re)) {
    const title = decodeEntities(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    const slug = (m[2].match(/\/venue\/([a-z0-9_-]+)/i) || [])[1];
    if (title && slug) out.set(title.toLowerCase(), slug.toLowerCase());
  }
  return out;
}
async function collectCyprusBzCities(seen, budget, bzPages = new Set()) {
  const deadline = Date.now() + BUDGET.cyprusbzCities;
  const MAX_CITY_VENUE_LOOKUPS = 12;
  let cityVenueLookups = 0;
  let added = 0;
  console.log('Собираю: Cyprus.BZ, афиши городов Восточного Кипра...');
  for (const [slug, cityRuName] of BZ_CITY_PAGES) {
    if (added >= budget || Date.now() > deadline) break;
    let html;
    try {
      html = await fetchPartial(`https://cyprus.bz/events/${slug}`, 60000);
    } catch (e) {
      console.error(`  Cyprus.BZ ${slug}: ${e.message}`);
      continue;
    }
    const events = jsonLdEvents(html);
    const venueSlugs = bzCityVenueSlugs(html);
    let cityAdded = 0;
    for (const ev of events) {
      if (added >= budget || cityAdded >= 10) break;
      const title = decodeEntities(ev.name || '').trim();
      const start = cyDate(ev.startDate);
      if (!title || !start) continue;
      if (seen.has(normKey(title, start))) {
        stats.skipped++;
        continue;
      }
      // Копия страницы cyprus.bz под другим слагом (ru/en) — не вставляем.
      const pg = canonBzPage(ev.url || '');
      if (pg && bzPages.has(pg)) {
        stats.skipped++;
        stats.bzDup++;
        continue;
      }
      const loc = ev.location || {};
      const locality = loc.address?.addressLocality || '';
      const place = loc.name || '';
      // Пин площадки: geo списка (если есть) → страница площадки по ссылке из карточки HTML.
      let placeGeo = null;
      const geo = loc.geo || {};
      const geoLat = parseFloat(geo.latitude);
      const geoLng = parseFloat(geo.longitude);
      if (cyBboxOk(geoLat, geoLng)) placeGeo = { lat: geoLat, lng: geoLng };
      if (!placeGeo && cityVenueLookups < MAX_CITY_VENUE_LOOKUPS && Date.now() < deadline) {
        const vSlug = venueSlugs.get(String(title).toLowerCase());
        if (vSlug) {
          cityVenueLookups++;
          placeGeo = await bzVenuePageGeo(vSlug);
          if (placeGeo) console.log(`  [гео-города] ${vSlug}: ${placeGeo.lat},${placeGeo.lng} — ${title.slice(0, 40)}`);
        }
      }
      const photos = cleanPhotoList(
        (Array.isArray(ev.image) ? ev.image : [ev.image]).map((i) => (typeof i === 'string' ? i : i?.url)),
      ).slice(0, 3);
      const priceRaw = ev.offers?.price ?? (Array.isArray(ev.offers) ? ev.offers[0]?.price : undefined);
      const priceNum = parseFloat(priceRaw);
      const description = stripHtml(ev.description || '');
      const lang = /[\u0400-\u04FF]/.test(`${title} ${description}`) ? 'ru' : 'en';
      const row = await buildRow({
        title,
        description,
        lang,
        start_date: start,
        end_date: ev.endDate ? cyDate(ev.endDate) : null,
        start_time: cyHM(ev.startDate),
        end_time: cleanEndTime({ start_date: start, start_time: cyHM(ev.startDate), end_date: ev.endDate ? cyDate(ev.endDate) : null, end_time: cyHM(ev.endDate) }),
        city: townFromName(
          cityRu(locality) || cityRu(`${place} ${title}`) || cityRuName,
          `${place} ${locality} ${ev.url || ''}`,
        ),
        cityEn: locality || slug,
        venue: place,
        lat: placeGeo ? placeGeo.lat : undefined,
        lng: placeGeo ? placeGeo.lng : undefined,
        address: cardAddress([place, locality], `${cityRuName}, Кипр`),
        website: ev.url || `https://cyprus.bz/events/${slug}`,
        photos,
        price: Number.isFinite(priceNum) ? priceNum : null,
        currency: Number.isFinite(priceNum) ? cleanCurrency(ev.offers?.priceCurrency || 'eur') : null,
        category: 'festival',
        catHint: `Источник: афиша Cyprus.BZ по городу ${cityRuName} (Восточный Кипр), место: ${place}, ${locality}`,
      });
      row.language = lang;
      if (await save(row, seen)) {
        added++;
        cityAdded++;
        const pg = canonBzPage(row.website);
        if (pg) bzPages.add(pg);
      }
    }
    console.log(`  ${slug}: событий на странице ${events.length}, добавлено ${cityAdded}`);
  }
  stats.cyprusbzCities = added;
  return added;
}

// ===== Основной цикл =====
async function main() {
  const { keys: seen, websites, bzPages, bzSeriesPages, rows: dbRows, venues } = await existingKeys();
  const started = new Date();
  console.log(
    `Старт сбора событий Кипра${DRY_RUN ? ' (DRY_RUN)' : ''}. `
    + `Уже в базе строк: ${dbRows}, ключей дублей: ${seen.size}, ссылок источников: ${websites.size}, `
    + `канонических страниц Cyprus.BZ: ${bzPages.size}, страниц-серий: ${bzSeriesPages.size}`,
  );

  // VisitCyprus отдаёт небольшой официальный календарь (~30 событий),
  // Cyprus Now — самый насыщенный источник, Cyprus.BZ добирает остаток бюджета.
  if (want('visitcyprus')) await collectVisitCyprus(seen, Math.min(60, MAX_EVENTS), websites);
  if (want('cyprusnow')) await collectCyprusNow(seen, Math.min(120, MAX_EVENTS), websites, venues);
  if (want('cyprusbzCities')) {
    await collectCyprusBzCities(seen, Math.min(25, Math.max(0, MAX_EVENTS - stats.visitcyprus - stats.cyprusnow)), bzPages);
  }
  if (want('cyprusbz')) {
    await collectCyprusBz(seen, Math.max(0, MAX_EVENTS - stats.visitcyprus - stats.cyprusnow - stats.cyprusbzCities), websites, bzPages, bzSeriesPages);
  }

  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(
    `Готово: добавлено ${stats.visitcyprus + stats.cyprusnow + stats.cyprusbz + stats.cyprusbzCities} `
    + `(VisitCyprus ${stats.visitcyprus}, Cyprus Now ${stats.cyprusnow}, `
    + `Cyprus.BZ города Востока ${stats.cyprusbzCities}, Cyprus.BZ sitemap ${stats.cyprusbz}), `
    + `пропущено ${stats.skipped} (из них копий страниц Cyprus.BZ ${stats.bzDup}, копий внутри интервала ${stats.coverDup}, дней деревень ${stats.villageDup}), ошибок ${stats.errors}, ${mins} мин.`,
  );
}

export { jsonLdEvents, canonBzPage, bzSeriesPagesFrom, bzPageSkip, cnCoverBySlug, cnPhotosFor, geoQueryParts, geoQueryCityOnly, bzCountryOnlyLocation, placeFromDescription, geocodePlaceHint, countryFieldFallback, haversineKm, isCountryCentroid, isCoarsePin, cardAddress, titleVillageCandidates, titleVillageAccept, TITLE_GEO_BUDGET, cityRu, CY_CITIES, nearestCity, bzStaleEntry, bzStaleHit, bzCityVenueSlugs };

// Модуль можно импортировать (скрипты проверки) — тогда сбор не запускается.
const isDirectRun = /collect-cyprus\.mjs$/.test((process.argv[1] || '').replace(/\\/g, '/'));
if (isDirectRun) {
  main().catch((e) => {
  if (isQuotaError(e)) quotaSkip();
    console.error('Критическая ошибка:', e.message);
    process.exit(1);
  });
}
