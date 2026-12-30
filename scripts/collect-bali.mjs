import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
import { pathToFileURL } from 'node:url';
// Сборщик событий Бали: Балифорум (baliforum.ru) → база Supabase (статус «на модерации»).
// Запускается по расписанию в GitHub Actions (или вручную).
// API Балифорума открытый, без ключа. Переменные окружения: SUPABASE_URL, SUPABASE_SERVICE_ROLE.
import { createClient } from '@supabase/supabase-js';
import { selectAll } from './db-rows.mjs';
import { extractPrice } from './price-llm.mjs';
import { extractCategory } from './category-llm.mjs';
import { isInternationalArtist } from './intl-llm.mjs';
import { extractContacts as extractSharedContacts } from './contacts-regex.mjs';
import { districtFor, districtForBali, districtCenter, BALI_DISTRICT_CENTERS, OUT_OF_BALI } from './bali-districts.mjs';
import { buildVenueDistrictRegistry, districtForVenue } from './venue-district.mjs';
import { stripInvisible } from './text-safe.mjs';
import { cleanEndTime } from './end-time-guard.mjs';
import { cleanStartTime } from './start-time-stub.mjs';
import { recurrenceOf } from './bali-recurrence.mjs';
import { seriesRefreshPatch } from './bali-series-refresh.mjs';
import { cardAddressBali } from './bali-address.mjs';
import { cleanCurrency } from './currency.mjs';
import { usableImages } from './lib/image-usable.mjs';
import { usableBaliPin, isOutOfIslandPin, kmFromBali } from './coarse-pin.mjs'; // грубый пин источника — не площадка (1508), событие вне острова (1541)

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const BASE = 'https://baliforum.ru';
const API = `${BASE}/api/v1/events`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

const MAX_EVENTS = Number(process.env.MAX_EVENTS || 300); // лимит новых событий за один запуск (предохранитель: токены LLM)
const MAX_PAGES = 60;    // предохранитель: сколько страниц листаем максимум
const DAYS_AHEAD = 120;  // горизонт планирования, дней
const DESC_LIMIT = 3000; // максимум символов описания (полные описания Балифорума длинные)
const DRY_RUN = process.env.DRY_RUN === '1'; // тест без записи в базу
const photoCache = new Map(); // url -> живая ли картинка (кэш на прогон, класс 1201)

// ===== Типы Балифорума → наши категории =====
const TYPE_MAP = {
  'Концерт': 'concert', 'Музыка': 'concert', 'Живая музыка': 'concert',
  'Импровизация': 'concert', 'Открытый микрофон': 'concert',
  'Вечеринка': 'party', 'Танцы': 'party',
  'Выставка': 'exhibition', 'Искусство': 'exhibition', 'Ремесло': 'exhibition',
  'Еда': 'food',
  'Бизнес': 'conference', 'IT': 'conference', 'Тренинг': 'conference',
  'Спорт': 'sport',
  'Игра': 'games', 'Квиз': 'games', 'Викторина': 'games',
  'Кино': 'lecture', 'Здоровье': 'lecture', 'Йога': 'lecture',
  'Медитация': 'lecture', 'Духовное': 'lecture',
  'Дети': 'festival', 'Семья': 'festival', 'Рождество': 'festival',
  'Ярмарка': 'festival', 'Шопинг': 'festival',
};
const DEFAULT_CAT = 'lecture';

// Центры районов и словари синонимов — в scripts/bali-districts.mjs (проверяются юнит-тестом).


// ===== Утилиты =====

function todayUtc() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function horizonDate() {
  const d = todayUtc();
  d.setUTCDate(d.getUTCDate() + DAYS_AHEAD);
  return d;
}

/** 'YYYY-MM-DD HH:MM:SS' -> Date (трактуем как местное время Бали, UTC+8) */
function parseBaliDate(s) {
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5]));
}

/**
 * Выбрать ближайшую будущую дату события (в пределах горизонта).
 * Возвращает { start, end, raw, lastRaw }: raw — запись-начало (её startAt/endAt идут
 * в start_date/start_time), lastRaw — запись, которой закончился НЕПРЕРЫВНЫЙ ряд дат.
 * Зачем lastRaw: у многодневных событий Балифорум ставит КАЖДЫЙ день отдельной записью
 * с endAt=null (чемпионат 10–11 октября = две записи), поэтому end_date, взятый только
 * из raw.endAt, у таких событий оставался пустым, хотя диапазон в ленте есть.
 * Ряд тянем только внутри короткого набора «безвременных» записей (разрыв ≤ 36 ч,
 * максимум MAX_RUN_RECORDS записей и MAX_RUN_DAYS дней) — длинные ежедневные серии
 * (вечеринки, занятия, выставки) остаются без end_date, иначе диапазон был бы выдуман.
 */
/** Границы авто-диапазона: ряд из коротких «безвременных» записей (см. pickDate) */
const MAX_RUN_DAYS = 5;
const MAX_RUN_RECORDS = 5;
/** Типы записей, у которых ряд дат — это НЕ одно многодневное событие, а серия вечеров */
const NO_STRETCH_TYPES = new Set(['Вечеринка']);

function isNightSeries(types) {
  if (!Array.isArray(types)) return false;
  return types.some((t) => t && NO_STRETCH_TYPES.has(typeof t === 'string' ? t : t.name));
}

// «Безвременная» запись: endAt отсутствует ИЛИ совпадает с startAt (заглушка 23:59:59
// = «время не указано», событие нулевой длительности). У таких записей endAt ЕСТЬ,
// и старая проверка `!raw.endAt` не растягивала ряд многодневного события: фестиваль
// Ubud Writers & Readers (записи 21–25.10 по 23:59:59) лёг карточкой одного дня.
export function noEndTime(raw) {
  if (!raw) return true;
  if (!raw.endAt) return true;
  return String(raw.endAt).slice(0, 19) === String(raw.startAt || '').slice(0, 19);
}

export function pickDate(eventDates, types) {
  if (!Array.isArray(eventDates) || !eventDates.length) return null;
  const now = todayUtc();
  const horizon = horizonDate();
  const future = eventDates
    .map((d) => ({ start: parseBaliDate(d.startAt), end: parseBaliDate(d.endAt), raw: d }))
    .filter((d) => d.start && d.start >= now && d.start <= horizon)
    .sort((a, b) => a.start - b.start);
  if (!future.length) return null;

  const H = 3600 * 1000;
  const limit = future[0].start.getTime() + MAX_RUN_DAYS * 24 * H;
  let end = future[0].end && future[0].end > future[0].start ? future[0].end : future[0].start;
  let lastRaw = future[0].raw;
  // Диапазон тянем ТОЛЬКО по короткому ряду «безвременных» записей (endAt нет или он равен
  // startAt — заглушка «время не указано»): так источник отдаёт настоящие многодневные события
  // (фестиваль 21–25.10 — пять записей 23:59:59), тогда как у сеансов/занятий/вечеринок у каждой
  // записи есть своё время (13:00→15:00), а у длинных рядов — свой смысл (выставка на месяц,
  // ежедневная вечеринка): растягивать их в один диапазон нельзя, это была бы выдуманная дата.
  if (noEndTime(future[0].raw) && future.length <= MAX_RUN_RECORDS && !isNightSeries(types)) {
    for (let i = 1; i < future.length; i++) {
      if (!noEndTime(future[i].raw)) break;
      const gap = future[i].start - end;
      if (gap < 0 || gap > 36 * H) break;
      if (future[i].start.getTime() > limit) break;
      end = future[i].start;
      lastRaw = future[i].raw;
    }
  }
  return { start: future[0].start, end, raw: future[0].raw, lastRaw };
}

/** Конец диапазона события по выбранному pickDate() */
export function endDateOf(when) {
  if (!when) return null;
  const endRaw = when.lastRaw || when.raw;
  if (endRaw.endAt) return endRaw.endAt.slice(0, 10);
  if (endRaw !== when.raw) return endRaw.startAt.slice(0, 10);
  return null;
}

function pickCategory(types) {
  if (!Array.isArray(types)) return DEFAULT_CAT;
  const names = types.map((t) => t.name);
  // Квизы и игры имеют приоритет: «Вечеринка» в списке не должна перебивать «Игру»
  for (const n of names) {
    if (n === 'Квиз' || n === 'Викторина' || n === 'Игра') return 'games';
  }
  for (const n of names) {
    const id = TYPE_MAP[n];
    if (id) return id;
  }
  return DEFAULT_CAT;
}

/** Декодировать HTML-entities: &#NNN;, &#xHH;, &amp;, &lt;, &gt;, &quot;, &apos;, &nbsp; */
function decodeEntities(s) {
  if (!s) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Текст описания из blocks: каждый блок — абзац, переносы строк сохраняются */
function extractDescription(detail) {
  const blocks = detail?.content?.blocks;
  if (!Array.isArray(blocks)) return '';
  const text = blocks
    .map((b) => (b.data && b.data.text ? b.data.text : ''))
    .map((t) => decodeEntities(t))
    // <a>-ссылки не теряем: «текст (url)», остальные теги удаляем ниже
    .map((t) => t.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([^<]*)<\/a>/gi, (m, href, txt) => `${txt.trim()} (${href})`))
    .map((t) => t.replace(/<[^>]+>/g, ''))
    .map((t) => t.trim())
    .filter(Boolean)
    .join('\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  return text.slice(0, DESC_LIMIT);
}

/** Контакты организатора из описания: telegram, email, телефон, сайт */
function extractContacts(detail) {
  const blocks = detail?.content?.blocks;
  if (!Array.isArray(blocks)) return {};
  const text = decodeEntities(
    blocks
      .map((b) => (b.type === 'linkTool' && b.data?.link ? b.data.link : b.data && b.data.text ? b.data.text : ''))
      .join(' ')
  );
  const out = {};
  // Telegram: ссылки t.me/telegram.me > @ник без ссылки (email не цепляем: перед @ буква)
  const tg = text.match(/(?:t\.me|telegram\.me)\/([a-zA-Z0-9_]+)/);
  if (tg) {
    out.contact_telegram = tg[0].startsWith('http') ? tg[0] : `https://${tg[0]}`;
  } else {
    const nick = text.match(/(?<![A-Za-z0-9_.+-])@([A-Za-z0-9_]{3,})/);
    if (nick) out.contact_telegram = `https://t.me/${nick[1]}`;
  }
  const email = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (email) out.contact_email = email[0];
  // Телефон: сначала явный префикс tel:, затем мобильные, затем стационарные индонезийские
  let phone = null;
  const telMatch = text.match(/tel:\s*\(?\d[\d\s\-()]{6,}\)?/i);
  if (telMatch) {
    phone = telMatch[0].replace(/^tel:\s*/i, '');
  } else {
    const m = text.match(/\+62[\d\s\-()]{7,}/)
      || text.match(/(?<![\d])\b0[78][\d]{2}[\d\s\-()]{6,}/)
      || text.match(/\(0\d{2,4}\)\s?\d{4,8}/)
      || text.match(/(?<![\d])\b0\d{2,4}[\s\-]\d{4,8}/);
    if (m) phone = m[0];
  }
  if (phone) out.contact_phone = phone.replace(/\s+/g, ' ').trim();
  // Instagram: https-ссылка > голая ссылка instagram.com/ник > inst:/ig:/instagram: ник
  const igHref = text.match(/https?:\/\/[^\s"'<>]*instagram\.com\/([A-Za-z0-9_.]+)/i);
  const igBare = igHref ? null : text.match(/instagram\.com\/([A-Za-z0-9_.]+)/i);
  const igNick = !igHref && !igBare ? text.match(/(?:^|\s)(?:instagram|inst|ig)\s*[:—-]?\s*@?([A-Za-z0-9_.]{3,})/i) : null;
  const igRaw = igHref || igBare || igNick;
  if (igRaw) {
    const user = igRaw[1];
    if (!['p', 'reel', 'explore', 'stories', 'accounts', 'tags', 'share', 'discover'].includes(user.toLowerCase())) {
      out.contact_instagram = `https://www.instagram.com/${user}/`;
    }
  }
  // Сайт: ПРИОРИТЕТНО linkTool-плашка (полный link), иначе первый URL с host не в исключениях
  const lt = blocks.find((b) => b.type === 'linkTool' && b.data?.link);
  if (lt) {
    const link = decodeEntities(lt.data.link);
    const host = link.replace(/^https?:\/\/(?:www\.)?/i, '').split('/')[0].toLowerCase();
    if (!/(^|\.)(t\.me|telegram\.me|baliforum\.ru|instagram\.com|facebook\.com|youtube\.com|wa\.me|goo\.gl|maps\.|api\.)/i.test(host)) {
      out.contact = link.replace(/[.,;!?]+$/, '');
    }
  }
  if (!out.contact) {
    const urls = text.match(/https?:\/\/[^\s"'<>]+/gi) || [];
    for (const u of urls) {
      const clean = u.replace(/[.,;!?]+$/, '');
      const host = clean.replace(/^https?:\/\/(?:www\.)?/i, '').split('/')[0].toLowerCase();
      if (!/(^|\.)(t\.me|telegram\.me|baliforum\.ru|instagram\.com|facebook\.com|youtube\.com|wa\.me|goo\.gl|maps\.|api\.)/i.test(host)) {
        out.contact = clean;
        break;
      }
    }
  }
  // WhatsApp и недостающие контакты — общим извлекателем (scripts/contacts-regex.mjs):
  // у Балифорума свой разбор, но он не знает про «пишите в WA: + 62 …». Заполняем
  // только ПУСТЫЕ поля, чтобы не перебивать приоритетный разбор.
  const shared = extractSharedContacts(text);
  const digits = (v) => String(v || '').replace(/\D/g, '');
  if (shared.whatsapp) out.contact_whatsapp = shared.whatsapp;
  if (!out.contact_telegram && shared.telegram) out.contact_telegram = `https://t.me/${shared.telegram.replace(/^@/, '')}`;
  if (!out.contact_email && shared.email) out.contact_email = shared.email;
  // Если тот же номер уже стоит телефоном — не дублируем его в телефон
  if (!out.contact_phone && shared.phone && digits(shared.phone) !== digits(out.contact_whatsapp)) {
    out.contact_phone = shared.phone;
  }
  if (out.contact_phone && out.contact_whatsapp && digits(out.contact_phone) === digits(out.contact_whatsapp)) {
    delete out.contact_phone;
  }
  if (!out.contact_instagram && shared.instagram) out.contact_instagram = `https://www.instagram.com/${shared.instagram}/`;
  return out;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} для ${url}`);
  return res.json();
}

/** Ключ дубля: title+дата в нижнем регистре (по всем статусам, не только moderation) */
function normKey(title, date) {
  return `${String(title || '').trim().toLowerCase()}|${String(date || '').trim()}`;
}

// Двойник записи ленты с ДРУГИМ слагом (класс 1561): Балифорум публикует одно событие
// двумя страницами (id 10621 «RAMPA в Savaya Bali» и id 11239 «Новогодняя вечеринка с Rampa
// в Savaya»; 11370/11336 «BRUNELLO» / «Brunello (Sunset Set)» — одна площадка, одна дата).
// Слаг-двойник «-N» ловит twinSite, а переименованные пары — нет: ключ title|start_date
// и website у них разные, liveDupeMatch тоже не видит (общих значимых слов <3).
// Признак: та же площадка (точка ≤150 м) + та же дата + общее ОТЛИЧИТЕЛЬНОЕ слово
// (имя артиста/тема). Служебные, типовые и слова площадки исключены, иначе «Новый год»
// или «мастер-класс» на одной площадке в один день склеивали бы РАЗНЫЕ события.
const BALI_TWIN_STOP = new Set([
  'выставка', 'концерт', 'вечеринка', 'мастер', 'класс', 'фестиваль', 'встреча', 'занятие', 'занятия',
  'йога', 'турнир', 'лекция', 'семинар', 'курс', 'шоу', 'праздник', 'новый', 'новая', 'новогодняя',
  'новогодний', 'рождественская', 'рождественский', 'ночь', 'день', 'ночной', 'вечер', 'утро',
  'детский', 'детям', 'взрослый', 'bali', 'бали', 'для', 'как', 'это', 'что', 'или', 'при', 'под', 'над',
  'the', 'and', 'for', 'with', 'from', 'night', 'party', 'live', 'show', 'event', 'events', 'special',
  'guest', 'sunset', 'set', 'presents', 'official', 'edition', 'experience', 'music', 'sound', 'sounds',
  'dinner', 'brunch', 'lunch', 'free', 'entry', 'tickets', 'ticket', 'doors', 'open', 'openair',
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'january', 'february',
  'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  // типовые названия игр/занятий: «Мафия (спортивная)» и «Мафия в Убуде» в один день —
  // РАЗНЫЕ игры одной площадки, общее слово «мафия» двойником не делает (замер 1561)
  'мафия', 'квиз', 'мозгобойня', 'игра', 'игры', 'завтрак', 'пикник', 'тренировка', 'практика',
  // месяцы по-русски (17.12.2026): в названиях Балифорума дата идёт хвостом «— 17 декабря»,
  // и «декабря» становилось «отличительным словом»: 4 вечера клуба Mesa 17–20.12 были сняты
  // как двойники чужих событий The Shady Pig (совпало только «декабря», лог «общие: декабря»).
  'январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь',
  'октябрь', 'ноябрь', 'декабрь', 'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]);
// Класс 1562 (15.12.2026): одна вечеринка NYE у Балифорума держится ТРЕМЯ слагами:
// 11153 «Новогодняя ночь в Desa Potato Head» (дата 30.12 — в самом описании «📅 31 декабря…
// 🕓 16:00–02:00»), 11240 «Новый год с The Avalanches и Danilo Plessow» (31.12 16:00) и
// 11310 «Новый Год 2026 в Potato Head Beach Club» (31.12 13:00). Тексты описаний совпадают
// составом (The Avalanches, Danilo Plessow, Dita, Dea, Kiwed, Gero, Klymax), т.е. это одна
// запись ленты; общих отличительных слов в НАЗВАНИИ нет, поэтому feedTwin пары не видит.
// Канон — 11240 (дата и время 16:00–02:00 сходятся с описанием). Эти слаги пропускаем;
// карточка-двойник d38c9595 (30.12) уже живая — снимается скриптом nye-twin-1562-apply.mjs.
const BALI_FEED_TWIN_SLUGS = new Set([
  'novogodnyaya-noch-v-desa-potato-head',
  'novyy-god-2026-v-potato-head-beach-club',
]);
const twinTokens = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 5 && !/^\d+$/.test(w) && !BALI_TWIN_STOP.has(w));

/** Отличительные слова названия: без служебных и без слов самой площадки («Savaya Bali»). */
export function twinWords(text, placeTitle = '') {
  const placeTok = new Set(twinTokens(placeTitle));
  return [...new Set(twinTokens(text))].filter((w) => !placeTok.has(w));
}

function kmPair(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dla = (b.lat - a.lat) * r, dlo = (b.lng - a.lng) * r;
  const h = Math.sin(dla / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dlo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Двойник в живых карточках Балифорума: та же дата, та же точка (≤150 м) и общее
 * отличительное слово. Возвращает карточку-двойника или null.
 */
export function feedTwin(liveFeed, { title, startDate, lat, lng, placeTitle }) {
  if (!Array.isArray(liveFeed) || !liveFeed.length) return null;
  if (lat == null || lng == null || Number.isNaN(Number(lat)) || Number.isNaN(Number(lng))) return null;
  const mine = twinWords(title, placeTitle);
  if (!mine.length) return null;
  for (const w of liveFeed) {
    if (String(w.start_date || '').slice(0, 10) !== startDate) continue;
    if (w.lat == null || w.lng == null) continue;
    if (Math.abs(w.lat - Number(lat)) > 0.002 || Math.abs(w.lng - Number(lng)) > 0.002) continue;
    if (kmPair({ lat: Number(lat), lng: Number(lng) }, { lat: w.lat, lng: w.lng }) > 0.15) continue;
    const their = twinWords(w.title, placeTitle);
    const common = their.filter((x) => mine.includes(x));
    if (common.length) return { ...w, common };
  }
  return null;
}

/**
 * Заголовок без эмодзи-мусора: Балифорум отдаёт название события вместе с
 * пиктограммами поста («Игра-квиз Мозгобойня Бали💜 4 года вместе🏝️»).
 * Снимаем пиктограммы/селекторы/zero-width и схлопываем пробелы.
 */
export function cleanTitle(text) {
  return stripInvisible(text || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?)])/g, '$1')
    .trim();
}

/** Загрузка ключей дублей + живых ссылок Балифорума (для защиты от повторов по slug) */
async function existingKeys() {
  let data;
  try {
    // Постранично: PostgREST отдаёт максимум 1000 строк на запрос, иначе ключи
    // части событий не загружаются и те же карточки вставляются заново.
    data = await selectAll(db, 'events', 'title, start_date, end_date, start_time, end_time, recurrence, website, status, city, address, lat, lng, id');
  } catch (e) {
    console.error('Ошибка чтения дублей:', e.message);
    return { seen: new Set(), liveWebsites: [], liveFeed: [], districtRegistry: new Map() };
  }
  const seen = new Set();
  const liveWebsites = [];
  const liveFeed = []; // живые карточки Балифорума: двойник с ДРУГИМ слагом (класс 1561)
  for (const e of data || []) {
    seen.add(normKey(e.title, e.start_date));
    if ((e.status === 'active' || e.status === 'moderation') && e.website) {
      liveWebsites.push({ id: e.id, website: e.website, start_date: e.start_date, end_date: e.end_date, start_time: e.start_time, end_time: e.end_time, recurrence: e.recurrence });
      if (/baliforum\.ru\/events\//.test(e.website) && typeof e.lat === 'number' && typeof e.lng === 'number') {
        liveFeed.push({ title: e.title, start_date: e.start_date, lat: e.lat, lng: e.lng, website: e.website });
      }
    }
  }
  // Реестр «площадка -> район»: у Балифорума одна площадка приходит с разными
  // адресными хвостами, поэтому район берём у большинства её карточек
  // (см. venue-district.mjs). Данные уже прочитаны — отдельного запроса нет.
  return { seen, liveWebsites, liveFeed, districtRegistry: buildVenueDistrictRegistry(data) };
}

// ===== Основной цикл =====

async function main() {
  const { seen, liveWebsites, liveFeed, districtRegistry } = await existingKeys();
  let inserted = 0;
  let refreshed = 0;
  let skipped = 0;

  outer:
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (inserted >= MAX_EVENTS) break;
    console.log(`Страница ${page}...`);
    let list;
    try {
      list = await fetchJson(`${API}?defaultList=1&page=${page}`);
    } catch (e) {
      console.error(`  ${e.message}`);
      break;
    }
    const events = list.data || [];
    if (!events.length) break;

    for (const ev of events) {
      if (inserted >= MAX_EVENTS) break outer;
      const when = pickDate(ev.eventDates, ev.types);
      if (!when) continue; // нет ближайшей будущей даты
      const place = ev.place;
      const loc = place && place.location;
      if (!ev.title || !ev.slug) continue;

      if (BALI_FEED_TWIN_SLUGS.has(ev.slug)) {
        console.log(`  [двойник-лента] ${ev.slug} — та же NYE-вечеринка Desa Potato Head, что и канон «Новый год с The Avalanches и Danilo Plessow»`);
        skipped++;
        continue;
      }

      // ВАЖНО: ключ дубля строим по ДЕКОДИРОВАННОМУ title (как он ляжет в базу),
      // иначе «&amp;» и «&» дают разные ключи и одно событие дублируется каждым прогоном
      // + снимаем эмодзи-мусор: Балифорум тащит ❣️🎨✨🍞 из поста прямо в название
      const title = cleanTitle(decodeEntities(ev.title));
      const key = normKey(title, when.raw.startAt.slice(0, 10));
      if (seen.has(key)) {
        skipped++;
        continue;
      }

      // Защита от дублей одного события Балифорума: тот же slug (website) уже есть
      // в живых — значит, это то же событие, у которого между прогонами «сдвинулась»
      // ближайшая дата (многодневное событие: вчера ближайшая была 29-е, сегодня 30-е).
      // Не создаём вторую карточку; 60 дней — запас на «следующий сезон» того же slug.
      const website = `${BASE}/events/${ev.slug}`;
      const startDate = when.raw.startAt.slice(0, 10);
      // Двойник записи ленты: платформа держит ОДНО событие двумя слагами (`slug` и `slug-1`)
      // с одинаковыми названием и датами (кейс курса йоги WYTT в Нуану, 21.10.2026: id 9629/9873,
      // 11 дат 1:1, две живые карточки на карте). Сравниваем ссылки без хвостового «-N»,
      // но допуск по дате — не более 1 дня: иначе под правило попадут РАЗНЫЕ вечера серии
      // (`last-light-v-savaya-bali-2` … `-14` идут по неделям).
      const normSite = (u) => String(u || '').replace(/-\d+$/, '');
      const twinSite = liveWebsites.find(
        (w) =>
          (w.website === website ||
            (normSite(w.website) === normSite(website) &&
              Math.abs((new Date(startDate) - new Date(w.start_date)) / 86400000) <= 1)) &&
          Math.abs((new Date(startDate) - new Date(w.start_date)) / 86400000) <= 60,
      );
      if (twinSite) {
        // ВЕТКА REFRESH (запуск 1892, корень «recurrence-зомби» 1891): тот же слаг уже
        // в базе, но у серии даты застыли от первого сбора — ленты eventDates ушли
        // вперёд, а карточка осталась на старых. Обновляем ТОЛЬКО даты/правило
        // (start_date/end_date/время/recurrence), текст/пин/адрес не трогаем.
        if (twinSite.website === website) {
          const feedRec = recurrenceOf(
            (ev.eventDates || []).map((d) => String(d.startAt || '').slice(0, 10)).filter((d) => d >= startDate),
          );
          const patch = seriesRefreshPatch(twinSite, {
            start_date: startDate,
            end_date: endDateOf(when),
            recurrence: feedRec,
            start_time: cleanStartTime(when.raw.startAt),
            end_time: when.raw.endAt ? when.raw.endAt.slice(11, 16) : null,
          });
          if (patch) {
            if (DRY_RUN) {
              console.log(`  [refresh-dry] «${title.slice(0, 40)}»: ${JSON.stringify(patch)}`);
              refreshed++;
            } else {
              const { error } = await db.from('events').update(patch).eq('id', twinSite.id);
              if (error) {
                console.error(`  Ошибка refresh «${title.slice(0, 40)}»: ${error.message}`);
              } else {
                refreshed++;
                console.log(`  [refresh] «${title.slice(0, 40)}» → ${patch.start_date || twinSite.start_date}${patch.end_date ? '–' + patch.end_date : ''}`);
              }
            }
          }
        }
        skipped++;
        continue;
      }

      // Двойник с ДРУГИМ слагом: «Новогодняя вечеринка с Rampa в Savaya» ↔ «RAMPA в Savaya Bali»
      // (id 11239/10621), «BRUNELLO» ↔ «Brunello (Sunset Set)» (id 11370/11336). Та же площадка
      // (точка ≤150 м), та же дата, общее отличительное слово — это одна запись ленты, вторая
      // карточка на карте была бы дублем (класс 1561).
      const twin = feedTwin(liveFeed, {
        title,
        startDate,
        lat: loc && loc.lat != null ? Number(loc.lat) : null,
        lng: loc && loc.lng != null ? Number(loc.lng) : null,
        placeTitle: place.title || '',
      });
      if (twin) {
        console.log(`  [двойник] «${title.slice(0, 45)}» = уже в базе «${String(twin.title).slice(0, 45)}» (${startDate}; общие: ${twin.common.join(',')})`);
        skipped++;
        continue;
      }

      // Детали: описание + контакты организатора
      let detail = {};
      try {
        const resp = await fetchJson(`${API}/${ev.slug}`);
        detail = resp.data || {};
      } catch (e) {
        console.error(`  Нет деталей для «${ev.title.slice(0, 40)}»: ${e.message}`);
      }

      const description = extractDescription(detail);
      const contacts = extractContacts(detail);
      const p = await extractPrice(description, ev.place?.cityName || 'Bali');
      // Категория: LLM точнее в спорных случаях; при ошибке/без ключа — старая логика
      const typesHint = ev.types?.length ? `Типы Балифорума: ${ev.types.map((t) => t.name).join(', ')}` : 'Bali';
      const llmCat = await extractCategory(description, typesHint);
      // Метка «международный артист»: только для концертов/музыки/живой музыки —
      // отличает гастролирующих артистов от местных кавер-бэндов и резидентов.
      const MUSIC_TYPES = ['концерт', 'музыка', 'живая музыка'];
      const isMusic = (ev.types || []).some((t) =>
        MUSIC_TYPES.some((w) => String(t.name || '').toLowerCase().includes(w)),
      );
      const isInternational = isMusic ? !!(await isInternationalArtist(ev.title, description)) : false;
      const endDate = endDateOf(when);
      const startTime = cleanStartTime(when.raw.startAt);
      const endTime = when.raw.endAt ? when.raw.endAt.slice(11, 16) : null;
      // districtName от источника бывает латиницей («Ubud», «Jimbaran») — в базу пишем русский
      // канон, иначе фильтр по городу на карте расщепляется («Ubud, Bali» vs «Убуд, Bali»).
      // Район: у Балифорума districtName непостоянен — один район приходит в разных
      // написаниях (Улувату / Печату (Улувату), Нуса-Дуа / Беноа (Нуса Дуа)), а иногда
      // «Нет в списке». Фильтр по городу на карте от этого расщепляется, поэтому:
      // 1) адрес карточки (самый надёжный источник: «Kerobokan Kelod, Kec. Kuta Utara»);
      // 2) словарь синонимов districtName; 3) как пришло.
      // Дубли-написания, уже разобранные в базе (04.10.2026): Гианьяр→Убуд, Букит→Беноа,
      // Денпасар (адрес Керобокан)→Керобокан, Бангли (адрес Джакарта)→вне Бали.
      const district = districtFor((loc && loc.address) || place.title || '', place.districtName);
      // Фото: у большинства событий Балифорума images пустой, реальные фото —
      // в media.content (previewUrl) и desktopPreview (обложка). Собираем из всех.
      // ВАЖНО (класс 1201): previewUrl иногда указывает на объект, которого в Storage
      // Балифорума НЕТ (403 AccessDenied) — такая картинка попадала в карточку и билась
      // на проде. Перед записью проверяем, что URL реально отдаёт байты.
      const photoCandidates = [
        ...((ev.media?.content || []).map((m) => m.previewUrl || m.originalUrl).filter(Boolean)),
        ...(ev.images || []).map((i) => i.previewUrl).filter(Boolean),
        ...(ev.desktopPreview?.previewUrl ? [ev.desktopPreview.previewUrl] : []),
      ].filter((u, i, arr) => arr.indexOf(u) === i);
      const photos = await usableImages(photoCandidates, { limit: 3, cache: photoCache });
      if (photos.length < photoCandidates.length) {
        console.log(`  [фото] отброшено ${photoCandidates.length - photos.length} битых URL (${title.slice(0, 40)})`);
      }

      // Точных координат нет — ставим центр района: событие видно на карте,
      // а в карточке будет «место уточнить у организатора».
      const center = districtCenter(district);
      // Корень класса «пин на центре острова» (запуск 1524): район из ленты, которого нет
      // в BALI_DISTRICT_CENTERS, молча падал на центр острова (-8.4095,115.1889) — до 60 км мимо.
      // Теперь такой пробел словаря видно в логе прогона.
      if (Math.abs(center.lat - BALI_DISTRICT_CENTERS.bali.lat) < 1e-6 && Math.abs(center.lng - BALI_DISTRICT_CENTERS.bali.lng) < 1e-6) {
        console.log(`  [район-неизвестен] «${district}» нет в BALI_DISTRICT_CENTERS — пин на центр острова (${title.slice(0, 40)})`);
      }
      // Грубый пин источника (округлённый до градуса/десятых) — это «где-то на
      // острове», а не площадка: такое значение уводит карточку на 10–37 км.
      // Такой пин отбрасываем и ставим центр района (запуск 1508).
      const srcPinOk = loc && loc.lat != null && loc.lng != null
        ? usableBaliPin(Number(loc.lat), Number(loc.lng))
        : false;
      if (loc && loc.lat != null && loc.lng != null && !srcPinOk) {
        console.log(`  [гео-грубый] пин источника ${loc.lat},${loc.lng} отброшен — центр района (${title.slice(0, 40)})`);
      }
      // Событие ленты ВНЕ Бали (запуск 1541): Балифорум иногда отдаёт событие с балийским
      // районом в districtName, но точкой площадки за сотни км — «HOPE RECORDS: Рождественская
      // ночь в The Backroom» (Пурвокерто, Ява, 613 км) приходил как «Чангу, Bali» с пином в Яве:
      // на карте Бали такой карточки нет, а в списке она выглядит балийской. Город вне Бали
      // источник не называет (address null), поэтому метку взять неоткуда — событие не наше.
      // Законные события Бали-брендов в Джакарте не задеты: у них район в OUT_OF_BALI.
      if (srcPinOk && isOutOfIslandPin(Number(loc.lat), Number(loc.lng)) && !OUT_OF_BALI.has(district)) {
        console.log(
          `  [вне-бали] пин ${loc.lat},${loc.lng} в ${Math.round(kmFromBali(Number(loc.lat), Number(loc.lng)))} км от Бали при районе «${district}» — пропуск (${title.slice(0, 40)})`,
        );
        continue;
      }
      const lat = srcPinOk ? Number(loc.lat) : center.lat;
      const lng = srcPinOk ? Number(loc.lng) : center.lng;
      // Сырой адрес источника — вход и для реестра площадок, и для санитайзера адреса.
      const rawAddress = (loc && loc.address) || place.title || null;

      // Метку района арбитрит реестр «площадка -> район»: Балифорум одной площадке
      // отдаёт разные адресные хвосты («…, Seminyak …» / «…, Kerobokan Kelod …»),
      // отчего площадка давала две метки в фильтре по городу (разбор — запуск 188).
      // Пин не трогаем: у площадки с реальными координатами он и так её собственный.
      // Реестр применяем ТОЛЬКО если адрес сам не называет канон-район: иначе историческая
      // ошибка метки в базе («Batu Mejan, Canggu» хранилась как «Кута») перебивает верный адрес.
      // Порядок обязателен: cityDistrict считается ДО cityLabel/rowAddress (был TDZ-баг 895).
      const regDistrict = districtForVenue({ address: rawAddress, lat, lng }, districtRegistry);
      const cityDistrict = districtForBali(rawAddress, place.districtName, regDistrict);
      if (cityDistrict !== district) {
        console.log(`  [район по площадке] «${district}» -> «${cityDistrict}» (${title.slice(0, 40)})`);
      }

      // Адрес идёт в ключ дедупа `city|title+address`: заглушка («Bali, Indonesia»)
      // не должна попадать в базу ни из одного поля источника.
      const cityLabel = OUT_OF_BALI.has(cityDistrict) ? cityDistrict : `${cityDistrict}, Bali`;
      const rowAddress = cardAddressBali(rawAddress, cityLabel);

      const row = {
        title,
        title_ru: title,
        description,
        description_ru: description,
        source_lang: 'ru',
        language: 'ru',
        start_date: startDate,
        end_date: endDate || null,
        start_time: startTime,
        end_time: cleanEndTime({ start_date: startDate, start_time: startTime, end_date: endDate, end_time: endTime }),
        city: cityLabel,
        address: rowAddress,
        lat,
        lng,
        category_id: llmCat || pickCategory(ev.types),
        website,
        contact: contacts.contact || null,
        contact_telegram: contacts.contact_telegram || null,
        contact_whatsapp: contacts.contact_whatsapp || null,
        contact_email: contacts.contact_email || null,
        contact_phone: contacts.contact_phone || null,
        contact_instagram: contacts.contact_instagram || null,
        photos,
        // free=true → price=0 («Бесплатно» на карточке); donation — отдельно (price остаётся null)
        price: p?.free ? 0 : (p?.price ?? null),
        currency: cleanCurrency(p?.currency),
        donation: !!p?.donation,
        is_international: isInternational,
        // Серия дат в ленте (клубы, курсы, выставки) → правило повтора, иначе карточку
        // архивирует archive-past.mjs сразу после первой даты (класс потерь 350).
        recurrence: recurrenceOf(
          (ev.eventDates || []).map((d) => String(d.startAt || '').slice(0, 10)).filter((d) => d >= startDate),
        ),
        status: 'moderation',
        source_type: 'collector',
      };

      const { error } = DRY_RUN ? { error: null } : await db.from('events').insert(row);
      if (error) {
        console.error(`  Ошибка вставки «${ev.title.slice(0, 40)}»: ${error.message}`);
      } else {
        inserted++;
        seen.add(key);
        // только что вставленная карточка — тоже двойник для остальных записей этого прогона
        liveFeed.push({ title, start_date: startDate, lat: row.lat, lng: row.lng, website });
        console.log(`  ${DRY_RUN ? '[dry] +' : '+'} ${ev.title.slice(0, 50)} (${row.city}, ${startDate} ${startTime || ''}) [${row.category_id}]${row.contact_telegram ? ' tg:' + row.contact_telegram : ''}`);
      }
    }
  }

  console.log(`Готово: добавлено ${inserted}, пропущено дублей ${skipped}${refreshed ? `, даты серий обновлено ${refreshed}` : ''}.`);
}

// Импорт модуля (юнит-проверки, фикс-скрипты) не должен запускать полный сбор:
// RUN сбор только когда модуль запущен напрямую (node scripts/collect-bali.mjs).
// Сравнение через pathToFileURL: ручная склейка `file://${argv[1]}` на Windows даёт
// `file://C:/…` против `file:///C:/…` у import.meta.url ⇒ локальный запуск молча выходил
// без работы (запуск 1541). В Actions (Linux) старая форма совпадала случайно.
const isDirectRun = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
})();
if (isDirectRun && !process.env.COLLECT_BALI_NO_RUN) {
  main().catch((e) => {
  if (isQuotaError(e)) quotaSkip();
    console.error('Критическая ошибка:', e.message);
    process.exit(1);
  });
}
