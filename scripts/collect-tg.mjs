import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
// Сборщик событий из русскоязычных Telegram-каналов афиш (Нячанг, Дананг).
// Каналы публичные: t.me/s/<username> отдаёт HTML без аккаунта.
// Поля: название, дата, время, место, адрес, координаты (из goo.gl/maps или геокодом),
// контакты организатора (t.me), цена (если в тексте), ссылка на пост.
// Запускается в GitHub Actions ежедневно; статус событий — «на модерации».
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { selectAll } from './db-rows.mjs';
import { extractPrice } from './price-llm.mjs';
import { extractCategory } from './category-llm.mjs';
import { extractTime } from './time-llm.mjs';
import { extractAddressLLM } from './address-llm.mjs';
import { extractAddress } from './address-regex.mjs';
// Мусорные «адреса» из постов («уточняйте у организаторов», «север») в карточку не берём.
import { cleanAddress, isCityAddress } from './address-junk.mjs';
import { cleanCardText } from './text-safe.mjs';
import { extractContacts } from './contacts-regex.mjs';
import { extractDateLLM } from './date-llm.mjs';
import { findEventZone } from './city-zones.mjs';
import { usableSourcePin } from './coarse-pin.mjs'; // грубый пин карт-ссылки — не площадка (1509)
import { cleanCurrency } from './currency.mjs';
import { cleanEndTime } from './end-time-guard.mjs'; // 1544: конец = началу / дневной «конец раньше» — null
import { plusCodeFromText } from './plus-code.mjs'; // плюс-код в адресе/посте — точная точка (1929)

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
// Nominatim блокирует браузерные UA (629 text/html), поэтому у геокодера свой идентифицирующий UA.
const GEO_UA = 'hermes-dot-events/1.0 (mypins.site)';
const MAX_EVENTS = Number(process.env.MAX_EVENTS || 300); // предохранитель: лимит за запуск (токены LLM)
const MAX_POSTS = Number(process.env.MAX_POSTS || 200);   // максимум постов на одну страницу канала
const MAX_PAGES_PER_CHANNEL = Number(process.env.MAX_PAGES_PER_CHANNEL || 5); // предохранитель: страниц на канал
const DRY_RUN = process.env.DRY_RUN === '1';

// Каналы: город, страна. fallback — координаты центра города, используются
// ТОЛЬКО как эталон для отбраковки в geocode (геокодер «угадал» центр),
// в координаты события НЕ подставляются.
const VN_KEYWORDS = ['квиз', 'йога', 'настолки', 'мафия', 'медитаци', 'мастер-класс', 'рисован', 'глин', 'концерт', 'вечеринк', 'выставк', 'фестивал', 'тур', 'экскурси', 'нетворк', 'speaking', 'english'];
const VN_FALLBACK = {
  'Нячанг': { lat: 12.2388, lng: 109.1967 },
  // Центр Дананга = Hải Châu (Nominatim 16.058954/108.219484; админ-граница 16.0685010/108.2240242).
  // Прежний 16.0544/108.2022 был на 2.5 км западнее: карточки без адреса/зоны вставали мимо центра.
  'Дананг': { lat: 16.058954, lng: 108.219484 },
};

/** Канал афиши Вьетнама: город + координаты центра (fallback) + UTC+7 */
function vnChannel(username, city) {
  return { username, city, country: 'VN', tzMin: 420, fallback: VN_FALLBACK[city], keywords: VN_KEYWORDS };
}

const CHANNELS = [
  // ——— Нячанг ———
  vnChannel('nyachang_ru', 'Нячанг'),
  // 1510: добавлены живые афиши Нячанга (проверено 29.12.2026, dry-run: у первой в ленте
  // 15 будущих событий с явной датой, у второй 11, у третьей 8 — события идут с датами,
  // ссылками на карты и контактами, формат тот же, что у nyachang_ru).
  vnChannel('afisha_nhatrang', 'Нячанг'),
  vnChannel('eventnhatrang', 'Нячанг'),
  vnChannel('nha_trang_afisha', 'Нячанг'),
  // ——— Дананг ———
  vnChannel('danang_afisha', 'Дананг'),
];

// ===== Месяцы и дни (русский) =====
const MONTHS = {
  'января': 1, 'февраля': 2, 'марта': 3, 'апреля': 4, 'мая': 5, 'июня': 6,
  'июля': 7, 'августа': 8, 'сентября': 9, 'октября': 10, 'ноября': 11, 'декабря': 12,
};
const WEEKDAYS = { 'понедельник': 1, 'понедельникa': 1, 'вторник': 2, 'вторника': 2, 'среду': 3, 'среда': 3, 'четверг': 4, 'четверга': 4, 'пятницу': 5, 'пятница': 5, 'субботу': 6, 'суббота': 6, 'воскресенье': 7, 'воскресенья': 7 };

// ===== Категории по ключевым словам =====
const CAT_RULES = [
  { cat: 'party', words: ['вечеринк', 'afterparty', 'party', 'танц', 'дискотека', 'батл'] },
  { cat: 'games', words: ['квиз', 'настолк', 'мафия', 'игра', 'турнир', 'викторин', 'своя игра', 'угадай'] },
  { cat: 'concert', words: ['концерт', 'живая музыка', 'музыкальн', 'джаз', 'dj', 'сет'] },
  { cat: 'workshop', words: ['мастер-класс', 'рисован', 'глин', 'творческ', 'создадим', 'лепить', 'курс'] },
  { cat: 'wellness', words: ['йога', 'медитаци', 'mindfulness', 'дыхательн', 'здоровь', 'психолог', 'терапи', 'массаж', 'практик'] },
  { cat: 'meetup', words: ['встреча', 'нетворк', 'клуб', 'speaking', 'english', 'разговорн', 'завтрак', 'сообщество', 'круглый стол'] },
  { cat: 'cinema', words: ['кино', 'кинопоказ', 'киноклуб', 'фильм'] },
  { cat: 'tour', words: ['тур', 'экскурси', 'треккинг', 'поход', 'дайвинг', 'водопад', 'поездк'] },
  { cat: 'exhibition', words: ['выставк', 'галере', 'арт'] },
  { cat: 'food', words: ['дегустаци', 'ужин', 'обед', 'завтрак', 'кулинарн', 'еда', 'кофе'] },
  { cat: 'sport', words: ['спорт', 'забег', 'кроссфит', 'тренировк', 'бег', 'сёрфинг', 'волейбол'] },
  { cat: 'festival', words: ['фестивал', 'ярмарк', 'праздник'] },
  { cat: 'conference', words: ['конференц', 'форум', 'лекци'] },
];
const DEFAULT_CAT = 'meetup';

function pickCategory(text) {
  const low = ` ${text.toLowerCase()} `;
  for (const r of CAT_RULES) {
    if (r.words.some((w) => low.includes(w))) return r.cat;
  }
  return DEFAULT_CAT;
}

// ===== Утилиты =====

function todayLocal() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Вычислить дату по дню недели (ближайшую, не раньше сегодня) */
function dateFromWeekday(wdNum, now) {
  const cur = now.getDay() || 7; // 1=Пн ... 7=Вс
  let diff = wdNum - cur;
  if (diff < 0) diff += 7;
  if (diff === 0) diff = 7; // сегодняшний день не берём — анонсы в будущее
  const d = new Date(now);
  d.setDate(d.getDate() + diff);
  return d;
}

/**
 * Пост несёт ЯВНУЮ дату, и она в прошлом → пост устарел, LLM-фолбэк звать нельзя.
 * Иначе «#дата: 24.10» (прошлое) ронял parseDate в null, LLM читал «в эту субботу»
 * и ставил СЛЕДУЮЩУЮ субботу (+7): карточка c55c6f77 (пост 24.10, прогон 25.10)
 * попала на 31.10 и прошедшее событие публиковалось как предстоящее.
 */
export function staleExplicitDate(text) {
  const now = todayLocal();
  const m0 = text.match(/(?:^|\n)\s*#?\s*дата\s*[:：]\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/iu);
  if (m0) {
    const day = +m0[1];
    const month = +m0[2];
    let year = m0[3] ? +m0[3] : now.getFullYear();
    if (m0[3] && m0[3].length === 2) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return new Date(year, month - 1, day) < now;
    }
  }
  const re = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?!\s*(?:км|km|кг|kg|%|ч\b|мин|м\b))/giu;
  let past = false;
  for (const m2 of text.matchAll(re)) {
    const day = +m2[1];
    const month = +m2[2];
    if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) continue;
    let year = m2[3] ? +m2[3] : now.getFullYear();
    if (m2[3] && m2[3].length === 2) year += 2000;
    const cand = new Date(year, month - 1, day);
    if (cand >= now) return false; // есть будущая явная дата — пост не устарел
    past = true;
  }
  return past;
}

/** Парсинг даты из текста поста. Возвращает {date: 'YYYY-MM-DD', time: 'HH:MM'} | null */
export function parseDate(text) {
  const now = todayLocal();
  let date = null;
  // Конец диапазона дат «5-8 января» / «5-8.01» (карточка лагеря 3ddbe91c 05–08.01:
  // сборщик брал из диапазона только начало, end_date оставался null и карточка
  // печатала однодневное событие). Заполняется ТОЛЬКО из явного диапазона дат.
  let rangeEnd = null;

  // 0) Служебный ярлык «#дата: 18.10» («дата: 18.10.26») — самой надёжной дате поста
  //    отдаём приоритет: человеческая строка («Воскресенье, 17 октября») в афишах
  //    бывает с опечаткой, и тогда LLM-фолбэк уводил дату на ГОД вперёд
  //    (карточка 028cf582 «Йога для мам», 17.10.2026 — суббота, а событие 18.10).
  const m0 = text.match(/(?:^|\n)\s*#?\s*дата\s*[:：]\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/iu);
  if (m0) {
    const day = +m0[1];
    const month = +m0[2];
    let year = m0[3] ? +m0[3] : now.getFullYear();
    if (m0[3] && m0[3].length === 2) year += 2000;
    const cand = new Date(year, month - 1, day);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      // Явный ярлык «#дата:» главнее дня недели: если он в ПРОШЛОМ, пост устарел.
      // Иначе парсер падал в ветку 3 (день недели) и «ПЯТНИЦА 23.10» превращалась
      // в следующую пятницу: карточка 8167746c (пост 23.10, прогон 24.10) уехала
      // на 30.10, и прошедшее событие публиковалось как предстоящее.
      if (cand < now) return null;
      date = cand;
    }
  }

  // 1) «21 августа» / «21 авг.» — число + месяц словом.
  //    Питфол (01.01.2027, карточка 3ddbe91c): ДИАПАЗОН «5-8 января» разбирался как
  //    «8 января» (регулярка видит только «8 января») ⇒ start_date брался КОНЕЦ диапазона,
  //    и карточка лагеря (5–8.01) вставала на 08.01. Начало диапазона — первое число.
  //    И ветка больше НЕ перебивает дату из служебного ярлыка «#дата: 05.01» (ветка 0).
  if (!date) {
  const m1r = text.match(/(\d{1,2})\s*[-–—]\s*(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/i);
  const m1 = m1r ? null : text.match(/(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/i);
  if (m1 || m1r) {
    const day = m1r ? +m1r[1] : +m1[1];
    const month = MONTHS[(m1r ? m1r[3] : m1[2]).toLowerCase()];
    let year = now.getFullYear();
    const cand = new Date(year, month - 1, day);
    if (cand < now) {
      // «25 декабря» в январе — анонс на следующий год (дата далеко в прошлом);
      // «21 августа» 22-го числа — уже прошедшее событие, не берём
      if ((now - cand) / 86400000 > 90) year++;
      else return null;
    }
    date = new Date(year, month - 1, day);
  }
  }

  // 2) «22.08» / «22/08» / «22.08.26»
  //    Раньше бралась только ПЕРВАЯ пара чисел и только если она в будущем; прошедшая
  //    пара молча проваливалась в ветку 3 (день недели), и «ПЯТНИЦА | 23.10» уезжала
  //    на следующую пятницу (+7 дней) — тот же корень, что починен для ярлыка «#дата:»
  //    в ветке 0 (карточка 8167746c). Теперь: перебираем ВСЕ пары, берём первую в
  //    будущем (серии «05.10, 12.10, 19.10» перестают цепляться за прошедшую),
  //    и если будущей нет — явная прошедшая дата означает устаревший пост → null.
  //    Единицы измерения (км, кг, %, ч, мин) парами дат не считаются.
  if (!date) {
    // Диапазон в точечной записи «5-8.01» / «5–8.01.27»: начало = ПЕРВОЕ число
    // (иначе цикл ниже видит «8.01» и берёт конец диапазона — тот же корень, что «5-8 января»).
    const rng = text.match(/(?<![\d.,])(\d{1,2})\s*[-–—]\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?![\d.,])/u);
    if (rng) {
      const d1 = +rng[1], mo = +rng[3];
      let y = rng[4] ? +rng[4] : now.getFullYear();
      if (rng[4] && rng[4].length === 2) y += 2000;
      if (mo >= 1 && mo <= 12 && d1 >= 1 && d1 <= 31) {
        const c1 = new Date(y, mo - 1, d1);
        if (c1 >= now) date = c1;
        else if (!rng[4] && (now - c1) / 86400000 > 90) date = new Date(y + 1, mo - 1, d1);
      }
    }
    const re = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?!\s*(?:км|km|кг|kg|%|ч\b|мин|м\b))/giu;
    let explicitPast = false;
    let farPast = null;
    for (const m2 of date ? [] : text.matchAll(re)) {
      const day = +m2[1];
      const month = +m2[2];
      if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) continue;
      let year = m2[3] ? +m2[3] : now.getFullYear();
      if (m2[3] && m2[3].length === 2) year += 2000;
      const cand = new Date(year, month - 1, day);
      if (cand >= now) { date = cand; break; }
      explicitPast = true;
      // «25.12» в январе без года — анонс на следующий год (как в ветке 1)
      if (!m2[3] && (now - cand) / 86400000 > 90) farPast = { day, month };
    }
    if (!date && farPast) date = new Date(now.getFullYear() + 1, farPast.month - 1, farPast.day);
    if (!date && explicitPast) return null; // явная дата в прошлом = пост устарел
  }

  // 3) День недели: «суббота 22.08» / «пятница 18:00»
  if (!date) {
    const m3 = text.match(/(понедельник|вторник|сред[ау]|четверг|пятниц[ау]|суббот[ау]|воскресень[ея])/i);
    if (m3) {
      const wd = WEEKDAYS[m3[1].toLowerCase()];
      date = dateFromWeekday(wd, now);
    }
  }

  if (!date) return null;

  // Диапазон дат → end_date (карточка 3ddbe91c 05–08.01: сборщик брал из диапазона
  // только начало, end_date оставался null и карточка печатала однодневное событие).
  // Ищем диапазон в тексте ЦЕЛИКОМ, независимо от того, какая ветка дала start:
  // когда дату ставит ярлык «#дата: 05.01», ветка «5-8 января» уже не выполняется.
  const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const startIso = isoOf(date);
  const rangeCands = [];
  const pushRange = (sDay, sMon, eDay, eMon, sYear) => {
    if (!(sMon >= 1 && sMon <= 12 && eMon >= 1 && eMon <= 12)) return;
    if (!(sDay >= 1 && sDay <= 31 && eDay >= 1 && eDay <= 31)) return;
    const s = new Date(sYear, sMon - 1, sDay);
    const e = new Date(sYear, eMon - 1, eDay);
    if (eMon < sMon) e.setFullYear(sYear + 1);
    if (isoOf(s) !== startIso) return;      // диапазон не про эту дату начала
    if (e <= s) return;
    if ((e - s) / 86400000 > 60) return;    // «5-8» через полгода — не диапазон события
    rangeCands.push(e);
  };
  const MONTH_RE = 'января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря';
  // «5-8 января»
  for (const m of text.matchAll(new RegExp(`(?<![\\d.,])(\\d{1,2})\\s*[-–—]\\s*(\\d{1,2})\\s+(${MONTH_RE})`, 'giu'))) {
    const mo = MONTHS[m[3].toLowerCase()];
    pushRange(+m[1], mo, +m[2], mo, date.getFullYear());
  }
  // «5-8.01» / «5-8.01.27»
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,2})\s*[-–—]\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?![\d.,])/gu)) {
    let yy = m[4] ? +m[4] : date.getFullYear();
    if (m[4] && m[4].length === 2) yy += 2000;
    pushRange(+m[1], +m[3], +m[2], +m[3], yy);
  }
  // «30 января - 2 февраля»
  for (const m of text.matchAll(new RegExp(`(\\d{1,2})\\s+(${MONTH_RE})\\s*[-–—]\\s*(\\d{1,2})\\s+(${MONTH_RE})`, 'giu'))) {
    pushRange(+m[1], MONTHS[m[2].toLowerCase()], +m[3], MONTHS[m[4].toLowerCase()], date.getFullYear());
  }
  if (rangeCands.length) {
    rangeCands.sort((a, b) => a - b);
    rangeEnd = isoOf(rangeCands[0]);
  }

  // Время: «14:00», «11:30», «11-30», «12:00-14:30».
  // Важно: точка (29.08) — это дата, а не время, поэтому разделитель только «:» или «-».
  // Питфол (18.11.2026, карточка 6bddd180 «ночёвка в горах»): диапазон ДАТ «21.11-22.11»
  // давал фрагмент «11-22» и превращался в выдуманное время 11:22. Дефисное время берём,
  // только если слева нет цифры/точки, а справа — цифры/точки (то есть это не кусок даты).
  let time = null;
  const tmColon = text.match(/(\d{1,2}):(\d{2})/);
  const tmDash = text.match(/(?<![\d.,])(\d{1,2})-(\d{2})(?![\d.,])/);
  // 4) Точка как разделитель времени: «9.00-10.30» (питфол dot 1083: пост t.me/nyachang_ru/26529
  // дал карточку «Йога в Нячанге» без времени). Принимаем ТОЛЬКО парный диапазон с «круглыми»
  // минутами и часом ≤ 12 — иначе диапазон дат «21.11-22.11» снова станет временем 21:11.
  const tmDot = text.match(/(?<![\d.,])(\d{1,2})\.(00|15|30|45)\s*[-–—]\s*(\d{1,2})\.(00|15|30|45)(?![\d.])/);
  if (tmColon && +tmColon[1] >= 0 && +tmColon[1] <= 23 && +tmColon[2] <= 59) {
    time = `${String(+tmColon[1]).padStart(2, '0')}:${tmColon[2]}`;
  } else if (tmDash && +tmDash[1] >= 0 && +tmDash[1] <= 23 && +tmDash[2] <= 59) {
    time = `${String(+tmDash[1]).padStart(2, '0')}:${tmDash[2]}`;
  } else if (tmDot && +tmDot[1] <= 12 && +tmDot[3] <= 23) {
    time = `${String(+tmDot[1]).padStart(2, '0')}:${tmDot[2]}`;
  }

  return {
    date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    end_date: rangeEnd,
    time,
  };
}

/** Из текста поста: цена. «200k», «200 000 VND», «250000», «50$», «50.000» → number */
function parsePrice(text) {
  const m = text.match(/(\d[\d\s.,]{2,})\s*(k|тыс|₫|vnd|đ|usd|\$|eur|₽|руб)/i);
  if (!m) return null;
  let n = parseFloat(m[1].replace(/\s/g, '').replace(/,/g, ''));
  if (m[2].toLowerCase() === 'k') n *= 1000;
  if (m[2] === '₫' || m[2].toLowerCase() === 'vnd' || m[2] === 'đ') return n; // VND оставим как есть
  return n;
}

/** Декодировать HTML-entities: &#NNN;, &#xHH;, &amp;, &lt;, &gt;, &quot;, &apos;, &nbsp;.
 *  Итеративно — покрывает двойное кодирование (&amp;#43; → &#43; → +). */
function decodeEntities(s) {
  if (!s) return s;
  let out = s;
  for (let i = 0; i < 5; i++) {
    const next = out
      .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(parseInt(d, 10)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Строка-приветствие/служебный зачин — не название события */
const GREETING_ONLY = /^(всем\s+привет|привет|здравствуй(те)?|добрый\s+(день|вечер)|доброе\s+утро|друзья|дорогие\s+\S+|уважаемые\s+\S+|внимание|анонс|афиша|напомина(ем|ю)|hello(\s+guys)?|hi(\s+guys)?|good\s+(morning|evening))$/iu;
const GREETING_PREFIX = /^(всем\s+привет|привет|здравствуйте|здравствуй|добрый\s+(день|вечер)|доброе\s+утро|друзья|дорогие\s+\S+|уважаемые\s+\S+|внимание|анонс|афиша|всем(?=[\s!,.…:)\-–—]|$)|hello(\s+guys)?|hi(\s+guys)?)[\s!,.…:)\-–—]+/iu;
const INVITE_PREFIX = /^(приглашаю|приглашаем)\s+(вас\s+)?(на|в)\s+/iu;
/** Служебная строка-ярлык («дата:», «где:», «стоимость:») — не название */
const SERVICE_LINE = /^(дата|когда|время|начало|где|место|адрес|стоимость|цена|вход|билеты|контакты|запись|телефон|канал|подпис)\s*[:：]/iu;
/** Строка обрывается на предлоге/союзе — автор афиши перенёс фразу по словам,
 *  название получается огрызком («Открытый урок по», «Театральное занятие для»).
 *  Латинские предлоги тоже: TG-каналы Вьетнама дублируют афишу по-английски. */
const DANGLING_TAIL = /(^|\s)(по|в|во|на|с|со|к|ко|о|об|обо|от|до|из|за|для|при|про|под|над|без|у|и|а|или|the|of|in|at|on|for|with|and|to)$/iu;
/** Строка обрывается на двоеточии/тире — автор начал фразу и продолжил на следующей
 *  строке. Без склейки карточка получает заголовок-огрызок «Групповая встреча:»
 *  (замер 20.10.2026: карточка d867e413, настоящий смысл — в следующей строке). */
const CONTINUES = /[:—–]$/u;
/** Строка-ХУК вместо названия события (замер 18.11.2026: 4 из 134 живых TG-карточек
 *  Вьетнама начинались с вопроса-приманки — «Любите квизы…?», «Го на инглиш brunch?»,
 *  «Кому Авито приносит деньги…?» — и вопрос уходил в title карточки и на карту).
 *  Хук — это вопрос, который либо адресован читателю (ты/вы/любите/хотите/рискнёшь),
 *  либо длинный (тизер), либо начинается с «Го…»/«Планы на …:». */
// Питфол: в JS `\b` — граница ASCII-слов, кириллицу он не видит («Любите…» не даёт
// границы после «е»), поэтому конец слова задан явным lookahead.
const WEND = '(?=[\\s,.!?…:;)\\-–—]|$)';
const HOOK_CTA = new RegExp(`^(а\\s+)?(ты|вы|тебя|вас)${WEND}`, 'iu');
const HOOK_VERB = new RegExp(`^(любите|хотите|готовы|знали|слышали|рискнёшь|рискнете|придёшь|пойдёшь|умеешь|помнишь|пробовал)${WEND}`, 'iu');

const HOOK_LEAD = /^(го|гоу|пошли|погнали)\s/iu;
const HOOK_PLANS = /^планы\s+на\s+/iu;
function isHookLine(s) {
  const t = String(s || '').trim();
  if (!t) return false;
  const q = /\?$/u.test(t);
  if (!q) return false;
  if (t.length > 55 || HOOK_CTA.test(t) || HOOK_VERB.test(t) || HOOK_LEAD.test(t)) return true;
  return HOOK_PLANS.test(t);
}
/** Имя события из строки-приглашения: «Приглашаю … в лабораторию близости
 *  „За пределами слов“» → «За пределами слов»; «Приходите на детективное
 *  расследование Detectit …» → «Детективное расследование Detectit». */
const INVITE_LINE = /^(?:приглаша(?:ю|ем)|приходите|приезжайте|присоединяйтесь)(?:\s+вас)?\s+(?:в|на|во)\s+(?<rest>.{4,})$/iu;
const INVITE_START = new RegExp(`^(приглаша(?:ю|ем)|приходите|приезжайте|присоединяйтесь)${WEND}`, 'iu');
/** Строка-приглашение, оборванная тире/двоеточием: «приглашает на занятие -» — название ниже */
const INVITE_NEXT_START = new RegExp(`^(приглаша(?:ю|ем|ет)|приходите|приезжайте|присоединяйтесь)${WEND}`, 'iu');
function titleFromInvite(s) {
  const t = String(s || '').trim();
  // Имя в кавычках («За пределами слов») — самый надёжный признак названия:
  // берём его даже если между «Приглашаю» и предлогом стоит объект
  // («Приглашаю мужчин и женщин в лабораторию близости …»).
  if (!INVITE_START.test(t)) return null;
  const quoted = t.match(/[«„"“]([^»"“]{4,60})[»"“]/u);
  if (quoted) return quoted[1].trim();
  const m = t.match(INVITE_LINE);
  if (!m) return null;
  let rest = m.groups.rest.replace(/[.!?]+$/u, '').trim();
  if (rest.length > 70) rest = rest.split(/,\s/)[0].trim();
  return rest.length >= 8 && rest.length <= 90 ? rest : null;
}


/** Маркер ПОВТОРА в тексте поста: «каждый вторник», «по субботам»,
 *  «еженедельно», «расписание занятий на неделю», «every Saturday», «weekly».
 *  Нужен ветке «продление серии»: без маркера повторный пост того же занятия на
 *  другую дату — РАЗОВОЕ событие на новую дату, а не повод сделать карточку
 *  вечной регуляркой (класс 1030/1031: «завтра в 11:00» и «🗓 8 ноября суббота»
 *  получали weekly и не снимались archive-past никогда). */
const DOW_RU = 'понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень[ея]';
const DOW_RU_PL = 'понедельникам|вторникам|средам|четвергам|пятницам|субботам|воскресеньям';
const DOW_EN = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const RECUR_MARKERS = [
  new RegExp(`кажд\\S*\\s+(?:${DOW_RU})`, 'iu'), // каждый вторник / каждую субботу
  /кажд\S*\s+недел/iu, // каждую неделю / каждые выходные недели
  /еженедельн/iu,
  new RegExp(`по\\s+(?:${DOW_RU_PL})`, 'iu'), // по субботам
  /раз\s+в\s+неделю/iu,
  /расписани[ея]\s+(?:занятий|практик|тренировок|мероприятий|на\s+недел)/iu,
  /повторя\S*\s+(?:кажд|по\s)/iu,
  new RegExp(`\\bevery\\s+(?:${DOW_EN}|week)\\b`, 'iu'),
  /\bweekly\b/iu,
];
export function hasRecurrenceMarker(text) {
  const t = String(text || '');
  if (!t) return false;
  return RECUR_MARKERS.some((re) => re.test(t));
}

/** Название: первая содержательная строка без эмодзи и служебных слов.
 *  Пост афиши часто начинается с приветствия («Всем привет!», «Друзья!») —
 *  брать приветствие заголовком нельзя, ищем первую строку-название. */
export function extractTitle(text) {
  const clean = (s) => s
    .replace(/[^\p{L}\p{N}\s.,!?«»"':()\-]/gu, ' ')
    // эмодзи вырезаны в пробел: «Всем 🙏. Практика … 🧘.» → «Всем . Практика … .»
    .replace(/\s+([.,!?;:])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = decodeEntities(text).split(/\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    let cand = clean(line);
    const bare = cand.replace(/[\s!,.…:)\-–—]+$/u, '');
    if (!cand || GREETING_ONLY.test(bare) || SERVICE_LINE.test(cand)) continue;
    cand = cand.replace(GREETING_PREFIX, '').replace(INVITE_PREFIX, '').trim();
    if (cand.length < 8) continue;
    // Хук вместо названия: замену берём ТОЛЬКО из строки-приглашения с именем
    // события (в кавычках или после «на/в»). Произвольную следующую строку брать
    // нельзя — замер 18.11.2026: у «Кому Авито…?» и «Планы на субботу…?» следующая
    // строка это абзац/тизер, и заголовок становился хуже.
    if (isHookLine(cand)) {
      for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
        const nc = clean(lines[j]);
        if (!nc || SERVICE_LINE.test(nc)) continue;
        const name = titleFromInvite(nc);
        if (name) { cand = name; break; }
      }
    }
    // Фраза автора перенесена на следующую строку: «Открытый урок по» + «йоге для
    // начинающих» — доклеиваем следующую строку, иначе карточка получает огрызок.
    // То же для строки, оборванной двоеточием/тире («Групповая встреча:» → далее суть).
    const dangling = DANGLING_TAIL.test(cand);
    if (dangling || CONTINUES.test(cand)) {
      for (let j = i + 1; j < lines.length && j <= i + 2; j++) {
        const next = clean(lines[j]);
        if (!next || SERVICE_LINE.test(next)) break;
        cand = `${cand} ${next}`.trim();
        if (!DANGLING_TAIL.test(cand) && !CONTINUES.test(cand)) break;
      }
      cand = cand.replace(DANGLING_TAIL, '').replace(/[:—–]+$/u, '').trim() || cand;
    }

    // Строка 1 = имя студии/площадки, строка 2 = «приглашает на занятие -», название
    // события — на строке ПОСЛЕ приглашения («ХУДОЖЕСТВЕННОЕ МОДЕЛИРОВАНИЕ (3D Art)»).
    // Без этого title = имя площадки (класс 1647: 8e886e37, ca273fcc).
    {
      const nx = lines.slice(i + 1, i + 4).map(clean).filter(Boolean);
      if (
        nx.length >= 2 &&
        INVITE_NEXT_START.test(nx[0]) &&
        /[-–—:]\s*$/u.test(nx[0]) &&
        nx[1].length >= 8 && nx[1].length <= 70 &&
        !SERVICE_LINE.test(nx[1]) && !GREETING_ONLY.test(nx[1].replace(/[\s!,.…:)\-–—]+$/u, ''))
      ) {
        cand = nx[1];
      }
    }

    const out = cand.charAt(0).toUpperCase() + cand.slice(1, 120);
    // хвостовая точка осталась от вырезанного эмодзи («… в Нячанге 🧘.»)
    return out.replace(/[\s.,;:]+$/u, '') || out;
  }
  const fallback = lines.map(clean).find((l) => {
    const bare = l.replace(/[\s!,.…:)\-–—]+$/u, '');
    return l.length >= 3 && !GREETING_ONLY.test(bare);
  });
  if (fallback) return fallback.slice(0, 120);
  return 'Событие в ' + (text.includes('Нячанг') ? 'Нячанге' : 'городе');
}

// ===== Парсинг HTML t.me/s/ =====

/** Разбить HTML на посты */
function splitPosts(html) {
  return html.split('<div class="tgme_widget_message_wrap').slice(1);
}

function parsePost(block) {
  // Убрать аватарку канала из шапки поста (div > a > i > img) — иначе она
  // попадает в photos как «реальное фото» (её URL тоже содержит «cdn»).
  block = block.replace(/<div class="tgme_widget_message_user">.*?<\/div>/gis, '');
  const pid = block.match(/data-post="([^"]+)"/)?.[1] || null;
  const dt = block.match(/datetime="([^"]+)"/)?.[1] || null;
  const tm = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>(.*?)<\/div>/s)?.[1] || '';
  const text = decodeEntities(
    tm
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/[ \t]+/g, ' ')
      .trim()
  );
  const links = [...new Set([...block.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]))];
  // Фото поста: обложки (background-image), <img> и постеры видео.
  // Оставляем только реальные фото (URL с «cdn»), отсекая иконки/логотипы telegram.org
  const photos = [
    ...[...block.matchAll(/background-image:\s*url\(['"]?([^'")]+)['"]?\)/g)].map((m) => m[1]),
    ...[...block.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]),
    ...[...block.matchAll(/poster="([^"]+)"/g)].map((m) => m[1]),
  ]
    .filter((u) => /cdn|telegram-cdn/i.test(u))
    .map((u) => (u.startsWith('//') ? `https:${u}` : u))
    .filter((u, i, arr) => arr.indexOf(u) === i)
    .slice(0, 5);
  return { pid, dt, text, links, photos };
}

// ===== Фото Telegram: своя копия вместо истекающей CDN-ссылки =====
// cdn*.telesco.pe отдаёт временные ссылки: через недели они 404, и на карточке
// остаётся битая картинка (23.10.2026 замер: 107 нерабочих URL у живых карточек,
// все — telesco). Скачиваем файл и кладём в свой публичный bucket photos.
const TG_PHOTO_BUCKET = 'photos';
const TG_PHOTO_MAX_BYTES = 5 * 1024 * 1024; // лимит bucket
const TG_PHOTO_MAX_TRIES = Number(process.env.TG_PHOTO_MAX_TRIES || 120); // загрузок за прогон (было 30: квота съедалась первыми постами, остальные карточки оставались без фото навсегда — лечится также шагом tg-photo-backfill.mjs)
const TG_PHOTO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const tgPhotoCache = new Map();
let tgPhotoTries = 0;

async function persistTgPhoto(url) {
  if (!/telesco\.pe|telegram-cdn/i.test(url)) return url;
  if (tgPhotoCache.has(url)) return tgPhotoCache.get(url);
  // Ссылка telesco.pe живёт недели и потом отдаёт 404 — хранить её в карточке нельзя
  // (25.11.2026: 21 живая карточка с битым первым фото). Не удалось сделать свою
  // копию — фото не сохраняем вовсе, карта покажет плейсхолдер вместо битой картинки.
  if (DRY_RUN) return url;
  if (tgPhotoTries >= TG_PHOTO_MAX_TRIES) {
    console.warn('  [фото] лимит загрузок исчерпан, ссылка CDN не сохраняется');
    return null;
  }
  tgPhotoTries++;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; events-map/1.0)' }, signal: ac.signal });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > TG_PHOTO_MAX_BYTES) return null;
    const mime = String(res.headers.get('content-type') || '').split(';')[0].trim();
    const ext = TG_PHOTO_EXT[mime];
    if (!ext) return null;
    const path = `tg/${createHash('md5').update(buf).digest('hex')}.${ext}`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${TG_PHOTO_BUCKET}/${path}`, {
      method: 'POST',
      headers: { apikey: SERVICE_ROLE, Authorization: `Bearer ${SERVICE_ROLE}`, 'content-type': mime, 'x-upsert': 'true' },
      body: buf,
    });
    if (!up.ok) {
      console.warn(`  [фото] копия не залилась: ${up.status}`);
      return null;
    }
    const pub = `${SUPABASE_URL}/storage/v1/object/public/${TG_PHOTO_BUCKET}/${path}`;
    tgPhotoCache.set(url, pub);
    return pub;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function persistTgPhotos(list) {
  const out = [];
  for (const u of list) out.push(await persistTgPhoto(u));
  return out.filter(Boolean);
}

/** Ссылки goo.gl/maps и t.me из поста */
function pickLinks(links, username) {
  const mapLinks = links.filter((l) => /maps\.app\.goo\.gl|goo\.gl\/maps|google\.(com|ru)\/maps/.test(l));
  const tgLinks = links.filter((l) => /t\.me\/[a-zA-Z0-9_]{3,}/.test(l) && !l.includes(username) && !l.includes('t.me/s/'));
  return { mapLinks, tgLinks };
}

/** Разрезолвить карту и достать координаты или адрес */
export async function resolveMap(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    const finalUrl = res.url || url;
    // координаты в формате @12.271,-109.198 или !3d12.27!4d109.19
    const m = finalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]), address: null, url: finalUrl };
    const m2 = finalUrl.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
    if (m2) return { lat: parseFloat(m2[1]), lng: parseFloat(m2[2]), address: null, url: finalUrl };
    // координаты в пути/параметрах: /maps/search/12.195690,+109.206839, ?q=12.19,109.20, ll=..., center=...
    const m3 = finalUrl.match(/\/(?:search|dir|place)\/(-?\d{1,3}\.\d+),\s*\+?(-?\d{1,3}\.\d+)/)
      || finalUrl.match(/[?&](?:q|query|ll|center|daddr|destination)=(-?\d{1,3}\.\d+),\s*\+?(-?\d{1,3}\.\d+)/);
    if (m3) return { lat: parseFloat(m3[1]), lng: parseFloat(m3[2]), address: null, url: finalUrl };
    // адрес из ?q=...
    const q = finalUrl.match(/[?&]q=([^&]+)/);
    if (q) return { lat: null, lng: null, address: decodeURIComponent(q[1].replace(/\+/g, ' ')).slice(0, 200), url: finalUrl };
    // адрес из /place/...
    const pl = finalUrl.match(/\/maps\/place\/([^/]+)/);
    if (pl) return { lat: null, lng: null, address: decodeURIComponent(pl[1].replace(/\+/g, ' ')).slice(0, 200), url: finalUrl };
    return { lat: null, lng: null, address: null, url: finalUrl };
  } catch {
    return { lat: null, lng: null, address: null, url };
  }
}

/** Геокодировать адрес через Nominatim (с городом).
 *  Пробует варианты: полный адрес, затем без названия заведения (по сегментам
 *  запятых) — «606 Cafe, 86 Đoàn Trần Nghiệp, ...» → «86 Đoàn Trần Nghiệp, ...».
 *  rejectNear — координаты центра города: если Nominatim вернул точку в радиусе
 *  ~0.01° от центра (геокодер «угадал» город по названию) — вариант не годится.
 *  Если ничего не нашлось — пробует поиск по НАЗВАНИЮ места (убирает стоп-слова:
 *  «кафе рядом с Океанус» → «Океанус Nha Trang»), затем словарь известных мест. */
// Латинская «гигиена» запроса к Nominatim. Замер 1532: адрес карточки с
// русскими токенами («…, Đà Nẵng 550000, Вьетнам» + город «Дананг» в суффиксе)
// даёт на Nominatim ПУСТО у 4 из 4 реальных адресов, а без них тот же адрес
// находит улицу (31 Phạm Cự Lượng → highway/residential, 3.8 км от центра).
// Поэтому кириллические сегменты и слова-страны из запроса выбрасываем.
export function latinAddr(s) {
  if (!s) return '';
  return String(s)
    .replace(/вьетнам|vietnam|việt nam|индонезия|indonesia|кипр|cyprus|таиланд|thailand/gi, ' ')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !/^[а-яёА-ЯЁ\s.\-/()0-9№]+$/.test(x))
    .join(', ')
    .replace(/,\s*,/g, ',')
    .replace(/^[\s,]+|[\s,]+$/g, '');
}

// Короткая «уличная» форма адреса для Nominatim. Замер 1534: полный адрес с
// пригородом/кварталом и названием заведения даёт ПУСТО у 5 из 5 карточек
// Нячанга («CCCP COFFEE HỒNG BÀNG, 112 Đ. Hồng Bàng, Tân Tiến, Nha Trang»),
// а сегмент «номер дома + улица» ВМЕСТЕ с городом находит улицу
// («112 Đ. Hồng Bàng, Нячанг» → Hong Bang Street, 12.24077,109.18943).
// Город обязателен: без него «112 Đ. Hồng Bàng» уезжает в Хошимин (10.75,106.65).
// Служебные «улицы» из TG-постов: «1st floor», «2 bedrooms», «3 этаж» — это не адрес,
// Nominatim на них отдаёт центр города (замер 1536: «1st floor, Дананг» → 1.17 км).
const STREET_JUNK = /^(?:floor|floors|storey|apt|apartment|room|rooms|block|building|suite|office|villa|house|bedroom|bedrooms|этаж|квартир[аы]|офис|дом|блок|корпус)\b/i;

/** Расстояние по прямой, км (для гейта «улица из другого города в 20 км») */
export function kmBetween(a, b) {
  const R = 6371;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Порог «улица принадлежит городу карточки». Замер 1536 (Дананг, живой Nominatim,
// 22 уличных адреса): 8 названий улиц существуют и в Хойане/Бантхаче, и Nominatim отдаёт
// точку в 22–60 км от центра Дананга ⇒ пин уезжал в чужой город. Внутри города все
// принятые точки легли в 0.8–5.4 км, поэтому 12 км отделяет их без риска.
export const STREET_MAX_KM = 12;

// Хвост адреса бывает назван не городом карточки, а соседней местностью («À Ố Show, Hoi An»
// при city «Дананг»). Замер 1537 (живой Nominatim по 12 адресам Дананга): после слияния
// провинций 2025 Хойан и Тамки отдают `address.city=Hoi An/Tam Ky`, а провинция у всех
// «Đà Nẵng» — провинция больше не различает. Различает `city` результата: если эта
// местность НАЗВАНА в адресе карточки, точка законна и на 20–60 км (событие в Хойане при
// метке Дананг), иначе — гейт 12 км (улица-тёзка).
const stripDia = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();

export function namesLocality(address, resultCity) {
  const rc = stripDia(resultCity).trim();
  if (!rc || rc.length < 3) return false;
  return stripDia(address).includes(rc);
}

export function streetQuery(address, city) {
  if (!address || !city) return '';
  const segs = latinAddr(address).split(',').map((s) => s.trim()).filter(Boolean);
  const street = segs.find((s) => {
    if (!/^\d+[A-Za-z0-9/-]*\s+[A-Za-zĐ]/.test(s)) return false;
    const rest = s.replace(/^\d+[A-Za-z0-9/-]*\s+/, '');
    return !STREET_JUNK.test(rest) && (rest.match(/\p{L}/gu) || []).length >= 3;
  });
  if (!street) return '';
  return `${street}, ${city}`;
}

export async function geocode(address, city, country, rejectNear) {
  if (!address) return null;
  // Мусор из Google-ссылок («..., street, ...») ломает поиск Nominatim
  address = address.replace(/,?\s*street\s*,?/gi, ', ').trim();
  // 0) Словарь подтверждённых вручную мест — ДО геокодера. Иначе Nominatim по
  //    вариантам адреса («La Villa Art hotel & restaurant, 176/3 Hùng Vương»)
  //    отдаёт произвольную улицу, и пин одной площадки гуляет по прогонам
  //    (кейс 705: у La Villa в истории четыре разных точки).
  const dictHit = placeCoords(address);
  if (dictHit) return dictHit;
  const parts = address.split(',').map((s) => s.trim()).filter(Boolean);
  const variants = [address];
  if (parts.length > 2) {
    variants.push(parts.slice(1).join(', ')); // убрать название заведения
    variants.push(parts.slice(2).join(', ')); // улица/район + город
  }
  for (const v of variants) {
    // Если в адресе уже есть город/страна («Đà Nẵng», «Nha Trang», «Вьетнам») —
    // суффикс «Дананг, VN» дублирует и ломает поиск, пробуем и без него.
    const queries = [`${v}, ${city}, ${country}`];
    if (/đà nẵng|da nang|nha trang|hội an|ho chi minh|вьетнам|vietnam|việt nam/i.test(v)) {
      queries.push(v);
    }
    for (const qs of queries) {
      // Гейт «точка далеко от города метки» нужен и здесь: замер 1931 —
      // «11 Lương Thế Vinh, Дананг, VN» вернуло улицу Lương Thế Vinh в Тамки
      // (15.586,108.475, 50 км от Дананга) через ЭТУ ветку, а гейт 12 км стоял
      // только в ветке 1c (уличная форма) ⇒ пин уезжал в чужой город.
      const r = await nominatim(qs, rejectNear, null, true);
      if (process.env.GEO_DEBUG) console.log(`[geo-dbg] q=«${qs}» → ${r ? `${r.lat},${r.lng} city=${r.city}` : 'null'}`);
      if (r && rejectNear && kmBetween(r, rejectNear) > STREET_MAX_KM && !namesLocality(address, r.city)) {
        console.log(`[гео-далеко] «${qs.slice(0, 60)}» → ${kmBetween(r, rejectNear).toFixed(1)} км (${r.city || '?'}), отброшено`);
        continue;
      }
      if (r) return r;
    }
  }
  // 1b) Латинская форма адреса без кириллицы и стран — с countrycodes.
  //     Замер 1532: именно этот путь находит улицу там, где полный запрос пуст.
  const cc = /^[a-z]{2}$/i.test(country || '') ? country.toLowerCase() : null;
  for (const v of variants) {
    const lv = latinAddr(v);
    if (!lv || lv === v) continue;
    const r = await nominatim(lv, rejectNear, cc, true);
    if (r && rejectNear && kmBetween(r, rejectNear) > STREET_MAX_KM && !namesLocality(address, r.city)) {
      console.log(`[гео-далеко] «${lv.slice(0, 60)}» → ${kmBetween(r, rejectNear).toFixed(1)} км (${r.city || '?'}), отброшено`);
      continue;
    }
    if (r) {
      console.log(`[гео-латиница] «${lv.slice(0, 70)}» → ${r.lat},${r.lng}`);
      return r;
    }
  }
  // 1c) Короткая улично-городская форма: «номер дома + улица, город». Замер 1534:
  //     полный адрес с кварталом/заведением пуст у 5/5, эта форма находит улицу.
  //     Гейт 1536: название улицы бывает и в соседнем городе (Хойан в 22 км) — такую
  //     точку не берём, иначе пин уезжает за город; дальше работает зона/центр.
  const sq = streetQuery(address, city);
  if (sq) {
    const r = await nominatim(sq, rejectNear, cc, true);
    if (r && rejectNear && kmBetween(r, rejectNear) > STREET_MAX_KM && !namesLocality(address, r.city)) {
      console.log(`[гео-улица-далеко] «${sq.slice(0, 60)}» → ${kmBetween(r, rejectNear).toFixed(1)} км (${r.city || '?'}), отброшено`);
    } else if (r) {
      console.log(`[гео-улица] «${sq.slice(0, 70)}» → ${r.lat},${r.lng}`);
      return { lat: r.lat, lng: r.lng };
    }
  }
  // 2) Поиск по названию: «кафе рядом с Океанус (север)» → «Океанус Nha Trang»
  const nameWords = address
    .replace(/[()]/g, ' ')
    .split(/[\s,]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w.toLowerCase()));
  const name = nameWords.slice(0, 3).join(' ');
  if (name && name !== address) {
    // Гейт далеко́й точки и здесь: «Lương Thế Vinh, Дананг, VN» → школа в Тханьхоа (400 км).
    for (const qname of [`${name}, ${city}, ${country}`, `${name}, ${city}`]) {
      const r = await nominatim(qname, rejectNear, null, true);
      if (r && rejectNear && kmBetween(r, rejectNear) > STREET_MAX_KM && !namesLocality(address, r.city)) {
        console.log(`[гео-далеко] «${qname.slice(0, 60)}» → ${kmBetween(r, rejectNear).toFixed(1)} км (${r.city || '?'}), отброшено`);
        continue;
      }
      if (r) return r;
    }
  }
  return null;
}

/** Один запрос к Nominatim с отбраковкой «угадал центр города» */
async function nominatim(query, rejectNear, cc = null, withCity = false) {
  try {
    const q = encodeURIComponent(query);
    const extra = withCity ? '&addressdetails=1' : '';
    const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${q}&format=json&limit=1${cc ? `&countrycodes=${cc}` : ''}${extra}`, {
      headers: { 'User-Agent': GEO_UA, Accept: 'application/json', 'Accept-Language': 'en' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data[0]) {
      const lat = parseFloat(data[0].lat);
      const lng = parseFloat(data[0].lon);
      if (rejectNear) {
        const dLat = lat - rejectNear.lat;
        const dLng = lng - rejectNear.lng;
        if (dLat * dLat + dLng * dLng < 0.01 * 0.01) return null; // «угадал центр»
      }
      const ad = data[0].address || {};
      return { lat, lng, city: ad.city || ad.town || ad.village || ad.municipality || '' };
    }
  } catch { /* ignore */ }
  return null;
}

// Слова: которые не несут гео-смысла в названии места
const STOP_WORDS = new Set([
  'кафе', 'ресторан', 'клуб', 'настольных', 'игр', 'настолки', 'мафия',
  'место', 'локация', 'адрес', 'рядом', 'около', 'возле', 'недалеко',
  'центре', 'север', 'юг', 'восток', 'запад', 'этаж', 'лифте', 'этаже',
  'приглашает', 'занятие', 'студия', 'сеть', 'заведение', 'при', 'на', 'в',
]);

// Известные места, которых нет в OpenStreetMap (координаты проверены вручную).
// Ключ — подстрока адреса (нижний регистр).
const PLACE_COORDS = [
  { key: 'океанус', lat: 12.273779, lng: 109.202092 },  // Muong Thanh Oceanus Apartment, север Нячанга
  { key: 'oceanus', lat: 12.273779, lng: 109.202092 },
  { key: 'neverland', lat: 12.2407732, lng: 109.1894251 }, // Neverland Adventure Club, 40 Hồng Bàng (центр)
  { key: 'boton blue', lat: 12.293901, lng: 109.212355 },  // Boton Blue Hotel & Spa, Phạm Văn Đồng (север)
  // Prime Space, 27 Đ. Số 7, Khu đô thị Hà Quang 2 (Nam Nha Trang). Nominatim этот адрес,
  // имя и «Кафе PRIME Нячанг» не находит, поэтому пин приходит только из словаря.
  // Точка подтверждена обратным геокодером: reverse 12.2461874,109.1783145 → «Đường số 7»
  // (улица из адреса); там же стоят три живые карточки того же адреса.
  { key: 'prime space', lat: 12.2461874, lng: 109.1783145 },
  { key: '27 đ. số 7', lat: 12.2461874, lng: 109.1783145 },
  { key: '27 d. so 7', lat: 12.2461874, lng: 109.1783145 }, // та же улица в латинской раскладке
  // M-Bar Sushi на 25-м этаже Maple Hotel, 16 Tôn Đản (Нячанг) — площадка серии
  // арт-лекций из TG. Nominatim по адресу «Maple hotel» точку не даёт (или отдаёт
  // центр города, который отбраковывается как «угадал центр»), поэтому пин уезжал
  // на центровой фолбэк. Точка подтверждена обратным геокодером:
  // reverse 12.2375614,109.1958739 → «M-Bar Sushi, 16, Tôn Đản, Phước Hòa, Nha Trang».
  { key: 'maple hotel', lat: 12.2375614, lng: 109.1958739 },
  // Soul House (кафе «Свои» у Muong Thanh Oceanus, север Нячанга): Nominatim по имени
  // и по адресу точку не даёт, а центр города (12.2388,109.1967) — фолбэк, 4 км мимо.
  { key: 'soul house', lat: 12.273779, lng: 109.202092 },
  { key: 'm-bar sushi', lat: 12.2375614, lng: 109.1958739 },
  { key: '16 tôn đản', lat: 12.2375614, lng: 109.1958739 },
  { key: '16 ton dan', lat: 12.2375614, lng: 109.1958739 },
  // La Villa Art hotel & restaurant, 176/3 Hùng Vương (Нячанг). Nominatim по имени
  // точку не даёт (`[]`), а по вариантам адреса отдаёт чужие улицы (Song Hào,
  // Lương Định Của) — в истории адреса четыре разных пина. Точка подтверждена
  // геокодером по адресу: «176 Hung Vuong» → дом 176/15 Hùng Vương, reverse этой
  // точки = «176/15, Hung Vuong Street», рядом 176/25.
  { key: 'la villa', lat: 12.2342796, lng: 109.1955115 },
  { key: '176/3 hùng vương', lat: 12.2342796, lng: 109.1955115 },
  { key: '176/3 hung vuong', lat: 12.2342796, lng: 109.1955115 },
  // CCCP Cafe (Нячанг, Tô Hiến Thành, Phước Hòa): Nominatim по имени «CCCP Cafe» отдаёт
  // то `[]`, то чужое место (rate-limit ≥1 запроса/сек — молчаливый пустой ответ), и пин
  // падал на центровую константу города. Точка — node 6402570186 `amenity/cafe`
  // «cccp cafe, Tô Hiến Thành» 12.23997,109.1922089; та же серия организатора 01.11
  // (карточка b7aa3a77) стоит ровно на ней. Другой филиал сети (CCCP COFFEE HỒNG BÀNG,
  // 112 Đ. Hồng Bàng, 12.2518861,109.187874) — под эту подстроку НЕ попадает.
  { key: 'cccp cafe', lat: 12.23997, lng: 109.1922089 },
  // An Thuong by Night, 100 Lã Xuân Oai (Дананг, Phường Ngũ Hành Sơn). Nominatim БЕЗ бокса
  // на «Lã Xuân Oai» отдаёт одноимённую улицу в ХОШИМИНЕ (10.83,106.80) — точка геокодера
  // уходит за 600 км от города и правило гео-мусора кладёт пин на центровую константу
  // Дананга (16.0544,108.2022), 4.9 км мимо. С боксом Дананга (`viewbox`+`bounded=1`) та же
  // улица находится: «Đường Lã Xuân Oai, Phường Ngũ Hành Sơn, Thành phố Đà Nẵng»
  // 16.0513715,108.247703; та же серия организатора (архивная aac37277, 16.10) стоит на ней.
  { key: 'an thuong by night', lat: 16.0513715, lng: 108.247703 },
  { key: 'lã xuân oai', lat: 16.0513715, lng: 108.247703 },
  // VICE Diner Club (Нячанг, 29 D. Hiến Quyền, Ba Làng). У части постов адрес — просто
  // «VICE» без улицы: Nominatim по такому имени молчит, и пин падал на центровую константу
  // Нячанга (12.2388,109.1967) в 5.7 км от клуба. Точка — 17 архивных карточек того же
  // адреса «VICE Diner Club, 29 D. Hiến Quyền»: 12.2899454,109.2060539. Подстрока `vice`
  // не годится (матчит «service»), поэтому полное имя + точное совпадение адреса в placeCoords.
  { key: 'vice diner club', lat: 12.2899454, lng: 109.2060539 },
  // Samurai Sushi and BBQ (Нячанг). В адресе поста только имя и «N28 Doan 26», Nominatim
  // по имени с боксом города даёт ресторан «Sushi Samurai», Nguyễn Thiện Thuật, Phước Hòa
  // 12.2380954,109.1937513 — иначе пин падает на центровую константу Нячанга.
  { key: 'samurai sushi', lat: 12.2380954, lng: 109.1937513 },
  // Nha Trang Center (Нячанг, Trần Phú) — торговый центр как адрес встречи; OSM-объект
  // «Nha Trang Center», Trần Phú, Phước Hòa 12.247757,109.1963298 (остановка у входа).
  { key: 'nha trang center', lat: 12.247757, lng: 109.1963298 },
];

/** Точка из словаря подтверждённых мест по подстроке адреса (или null). */
export function placeCoords(address) {
  if (!address) return null;
  const low = String(address).toLowerCase().trim();
  // адрес-огрызок «VICE» (без улицы) — точное совпадение, чтобы не ловить «service»
  if (low === 'vice') return { lat: 12.2899454, lng: 109.2060539 };
  for (const p of PLACE_COORDS) {
    if (low.includes(p.key)) return { lat: p.lat, lng: p.lng };
  }
  return null;
}

/** t.me-ник → удобный формат для нашей базы */
function normalizeTg(link) {
  const m = link.match(/t\.me\/([a-zA-Z0-9_]{3,})/);
  return m ? '@' + m[1] : null;
}

/** Обратный геокодинг: координаты → адрес (Nominatim), fallback когда адреса нет */
async function reverseGeocode(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&accept-language=ru`;
    const res = await fetch(url, { headers: { 'User-Agent': GEO_UA, 'Accept-Language': 'ru' } });
    if (!res.ok) return null;
    const d = await res.json();
    return d.display_name || null;
  } catch {
    return null;
  }
}

// ===== Основной цикл =====

/** Ключ дубля: title+дата в нижнем регистре (по всем статусам, не только moderation) */
function normKey(title, date) {
  return `${String(title || '').trim().toLowerCase()}|${String(date || '').trim()}`;
}

/** Ключ «той же афиши»: title + город — для объединения повторных анонсов в расписание */
function sameTitleKey(title, city) {
  return `${String(title || '').trim().toLowerCase()}|${String(city || '').trim()}`;
}

/** Загрузка ключей дублей + живых событий (для объединения повторных анонсов) */
// ===== Кросс-канальные дубли: одна и та же афиша в разных каналах =====
// 29.12.2026: с добавлением каналов Нячанга один и тот же концерт приходит из двух
// каналов разными постами: «Мумий Тролль Нячанг» (nha_trang_afisha) и ««Мумий Тролль»
// концерт в Нячанге 8 января» — ключ title|start_date их не видит, а dedupe-events
// склеивает только по 3+ общим словам и одному адресу. Ловим на входе: тот же город
// и та же дата + 2 общих ЗНАЧИМЫХ слова (транслит, первые 5 букв, служебные слова
// вроде «мастер-класс», «концерт», «встреча» и город — мимо).
const TG_TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ы: 'y', э: 'e', ю: 'yu', я: 'ya', ь: '', ъ: '' };
const TG_TOKEN_STOP = new Set(['maste', 'klass', 'konce', 'vstre', 'treni', 'prakt', 'ioga', 'yoga',
  'veche', 'igra', 'kviz', 'novog', 'novyi', 'prazd', 'shkol', 'obuch', 'zanya', 'mesto', 'gorod',
  'centr', 'sever', 'prazd', 'master', 'class', 'dance', 'night', 'party', 'music', 'show', 'club']);

export function tgTitleTokens(title) {
  const lat = [...String(title || '').toLowerCase()].map((c) => (TG_TRANSLIT[c] ?? c)).join('');
  const out = new Set();
  for (const w of lat.match(/[a-z0-9а-яё]+/gi) || []) {
    if (w.length < 3) continue;
    const t = w.slice(0, 5);
    if (TG_TOKEN_STOP.has(t)) continue;
    out.add(t);
  }
  return out;
}

/** Токен-ключ города (иначе «Нячанг» в названии совпадает с городом), для сравнения названий. */
function tgCityTokens(city) {
  return tgTitleTokens(city);
}

/** Похоже ли название на уже собранное в этом городе на эту дату (2+ общих значимых слова).
 *  Одно общее слово — тоже дубль, если это имя/бренд (длина ≥4) и время начала совпадает
 *  (±30 мин): «GUF Нячанг» ↔ «Гуф в Нячанге Asia Tour» (транслит даёт guf), а разные
 *  занятия одного вида («ХАТХА-ЙОГА» ↔ «ПРАКТИКА ХАТХА-ЙОГИ») в разное время — не дубль. */
export function tgTitleDupe(title, city, list, time = null) {
  const a = tgTitleTokens(title);
  for (const t of tgCityTokens(city)) a.delete(t);
  if (a.size < 1) return null;
  const mins = (t) => {
    if (!t) return null;
    const m = String(t).match(/^(\d{1,2}):(\d{2})/);
    return m ? +m[1] * 60 + +m[2] : null;
  };
  const t0 = mins(time);
  for (const row of list || []) {
    const b = tgTitleTokens(row.title);
    for (const t of tgCityTokens(city)) b.delete(t);
    const common = [...a].filter((x) => b.has(x));
    if (common.length >= 2) return { common, title: row.title };
    if (common.length === 1 && common[0].length >= 3 && (a.size === 1 || b.size === 1)) {
      const t1 = mins(row.time);
      if (t0 !== null && t1 !== null && Math.abs(t0 - t1) <= 30) return { common, title: row.title };
    }
  }
  return null;
}

async function existingKeys() {
  let data;
  try {
    // Постранично: PostgREST отдаёт максимум 1000 строк на запрос, иначе ключи
    // части событий не загружаются и те же карточки вставляются заново.
    data = await selectAll(
      db,
      'events',
      'id, title, start_date, end_date, recurrence, website, status, city, start_time',
    );
  } catch (e) {
    console.error('Ошибка чтения дублей:', e.message);
    return { seen: new Set(), sites: new Set(), siteDates: new Map(), liveByTitle: new Map(), byCityDate: new Map() };
  }
  const seen = new Set();
  const sites = new Set();
  // website → набор дат: пост уже собран НА ЭТУ дату (защита от дублей, когда
  // LLM перевёл название иначе и ключ title|start_date не совпал).
  const siteDates = new Map();
  const liveByTitle = new Map();
  // `${city}|${date}` → [{ title }] живых/на модерации карточек: для кросс-канального дубля
  const byCityDate = new Map();
  for (const e of data || []) {
    seen.add(normKey(e.title, e.start_date));
    if (e.website) {
      const w = String(e.website).trim();
      sites.add(w);
      if (!siteDates.has(w)) siteDates.set(w, new Set());
      siteDates.get(w).add(String(e.start_date));
    }
    if (e.status === 'active' || e.status === 'moderation') {
      const k = sameTitleKey(e.title, e.city);
      if (!liveByTitle.has(k)) liveByTitle.set(k, []);
      liveByTitle.get(k).push(e);
      const dk = `${e.city}|${String(e.start_date || '').slice(0, 10)}`;
      if (!byCityDate.has(dk)) byCityDate.set(dk, []);
      byCityDate.get(dk).push({ title: e.title, time: e.start_time ? String(e.start_time).slice(0, 5) : null });
    }
  }
  return { seen, sites, siteDates, liveByTitle, byCityDate };
}

/** Страница канала: первая, или ?before=<pid> — посты старше указанного */
async function fetchChannel(username, before) {
  const url = before
    ? `https://t.me/s/${username}?before=${before}`
    : `https://t.me/s/${username}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} для t.me/s/${username}`);
  return res.text();
}

async function main() {
  const { seen, sites, siteDates, liveByTitle, byCityDate } = await existingKeys();
  let inserted = 0;

  for (const ch of CHANNELS) {
    if (inserted >= MAX_EVENTS) break;
    console.log(`Канал: ${ch.username} (${ch.city})`);
    let before = null; // pid первого поста страницы → следующая страница (?before=)
    for (let page = 1; page <= MAX_PAGES_PER_CHANNEL; page++) {
      if (inserted >= MAX_EVENTS) break;
      let html;
      try {
        html = await fetchChannel(ch.username, before);
      } catch (e) {
        console.error(`  ${e.message}`);
        break;
      }

      const posts = splitPosts(html).slice(0, MAX_POSTS).map(parsePost);
      console.log(`  Страница ${page}: постов ${posts.length}`);
      if (!posts.length) break;

      // Листаем дальше: before = pid первого поста текущей страницы.
      // Если страница не сдвинулась (тот же pid) — канал закончился.
      const firstPid = posts.find((p) => p.pid)?.pid?.split('/').pop() ?? null;
      if (!firstPid || firstPid === before) break;
      before = firstPid;

      for (const post of posts) {
        if (inserted >= MAX_EVENTS) break;
        if (!post.pid || !post.text) continue;
        // Страховка «страница поста уже собрана»: при смене/правке title ключ
        // title|start_date не находит старую карточку и тот же пост вставился бы
        // второй раз (питфол 1647: Set sites строился, но нигде не читался).
        if (sites.has(`https://t.me/${post.pid}`)) {
          console.log(`  - ${post.pid}: страница уже собрана — пропуск`);
          continue;
        }
        const cleanText = decodeEntities(post.text);

        // Событие должно содержать дату в будущем. Сначала regex (дёшево, для
        // всех постов); если не нашёл, а пост длинный — LLM ловит нестандартные
        // формулировки («в следующую пятницу», «29 сентября в 19:00»).
        // LLM зовём ТОЛЬКО для постов без regex-даты (экономия токенов).
        let when = parseDate(post.text);
        if (!when && staleExplicitDate(post.text)) {
          console.log(`  - ${post.pid}: явная дата поста в прошлом — пропуск (LLM не зовём)`);
          continue;
        }
        if (!when && post.text.length >= 80) {
          const llmDate = await extractDateLLM(post.text, ch.tzMin);
          if (llmDate?.start_date) {
            when = { date: llmDate.start_date, time: llmDate.start_time || null };
            console.log(`  ${post.pid}: дата через LLM — ${when.date}${when.time ? ' ' + when.time : ''}`);
          }
        }
        if (!when) {
          console.log(`  - ${post.pid}: нет даты — пропуск`);
          continue;
        }

        // Пропускаем события, которые уже начались/закончились к моменту сбора
        const cityTz = ch.tzMin ?? 7 * 60;
        const cityNow = new Date(Date.now() + cityTz * 60000);
        const todayCity = `${cityNow.getUTCFullYear()}-${String(cityNow.getUTCMonth() + 1).padStart(2, '0')}-${String(cityNow.getUTCDate()).padStart(2, '0')}`;
        if (when.date < todayCity) {
          console.log(`  - ${post.pid}: дата в прошлом (${when.date}) — пропуск`);
          continue;
        }
        // Предохранитель «дата на год вперёд»: афиша канала не анонсирует событие
        // за полгода вперёд, такая дата — следствие опечатки в посте или ошибки
        // LLM-фолбэка (028cf582: «Воскресенье, 17 октября» → 2027-10-17).
        const horizonDate = new Date(Date.parse(todayCity) + 180 * 86400000).toISOString().slice(0, 10);
        if (when.date > horizonDate) {
          console.log(`  - ${post.pid}: дата слишком далеко (${when.date} > ${horizonDate}) — пропуск`);
          continue;
        }
        if (when.date === todayCity && when.time) {
          const [hh, mm] = when.time.split(':').map(Number);
          const nowMin = cityNow.getUTCHours() * 60 + cityNow.getUTCMinutes();
          if (hh * 60 + mm <= nowMin) {
            console.log(`  - ${post.pid}: уже началось (${when.time}) — пропуск`);
            continue;
          }
        }

        const title = cleanCardText(extractTitle(post.text));
        const key = normKey(title, when.date);
        if (seen.has(key)) continue;

        // Кросс-канальный дубль: тот же город + дата + 2 общих значимых слова названия
        const cdKey = `${ch.city}|${when.date}`;
        const titleDupe = tgTitleDupe(title, ch.city, byCityDate.get(cdKey), when.time);
        if (titleDupe) {
          console.log(`  - ${post.pid}: дубль названия (${titleDupe.common.join(', ')}) ↔ «${titleDupe.title.slice(0, 40)}» — пропуск`);
          continue;
        }

        // Повторный анонс того же занятия (еженедельная афиша): тот же канал,
        // то же название, дата в пределах 14 дней от первой — продлеваем
        // расписание (recurrence weekly) вместо создания новой карточки.
        const twins = (liveByTitle.get(sameTitleKey(title, ch.city)) || []).filter(
          (e) => e.website && e.website.startsWith(`https://t.me/${ch.username}/`),
        );
        const twin = twins.find((e) => {
          const diff = Math.round(
            (new Date(`${when.date}T00:00:00`).getTime() - new Date(`${e.start_date}T00:00:00`).getTime()) / 86400000,
          );
          return diff > 0 && diff <= 14;
        });
        if (twin) {
          // Продлеваем серию ТОЛЬКО при маркере повтора в тексте нового поста.
          // Без маркера это разовый анонс на другую дату: раньше он превращал
          // карточку в вечный weekly, и прошедшее разовое событие не снималось
          // archive-past (кейсы a2c80b74 «завтра в 11:00», 2ed82c7f «8 ноября»).
          if (!hasRecurrenceMarker(post.text)) {
            console.log(`  ~ серия не продлена (нет маркера повтора): ${title.slice(0, 45)} | ${when.date} (${ch.city})`);
          } else {
          const isoDow = (s) => new Date(`${s}T00:00:00`).getDay() || 7; // 1=Пн..7=Вс
          const newDow = isoDow(when.date);
          const curDow = isoDow(twin.start_date);
          const rec =
            twin.recurrence && twin.recurrence.freq === 'weekly' && Array.isArray(twin.recurrence.days)
              ? { freq: 'weekly', days: [...twin.recurrence.days] }
              : { freq: 'weekly', days: [] };
          if (!rec.days.includes(curDow)) rec.days.push(curDow);
          if (!rec.days.includes(newDow)) rec.days.push(newDow);
          // end_date для серии НЕ ставим: дата последнего анонса — не конец серии.
          // Раньше здесь писалось `end_date = when.date`, из-за чего у регулярки
          // оставался прошедший конец, карточка становилась active-но-невидимой
          // (класс «зомби», запуск 982; горизонт поиска даты = end_date).
          const { error: uErr } = DRY_RUN
            ? { error: null }
            : await db.from('events').update({ recurrence: rec, end_date: null }).eq('id', twin.id);
          if (uErr) {
            console.error(`  Ошибка продления расписания «${title.slice(0, 40)}»: ${uErr.message}`);
          } else {
            seen.add(key);
            console.log(`  ~ расписание продлено: ${title.slice(0, 45)} | +${when.date} (${ch.city})`);
          }
          continue;
          }
        }

        const { mapLinks, tgLinks } = pickLinks(post.links, ch.username);
        const contacts = tgLinks.map(normalizeTg).filter(Boolean);
        const tgMain = contacts.find((c) => !c.includes('bot')) || contacts[0] || null;
        // Контакты из ТЕКСТА поста: WhatsApp («пишите в WA: + 62 …»), телефон по
        // метке, почта, инстаграм. Раньше в карточку уходил только t.me из ссылок,
        // и если организатор указал лишь номер WhatsApp — контакта не было вовсе.
        const textContacts = extractContacts(post.text, post.links);

        // Координаты: из карты или геокодом
        let lat = null;
        let lng = null;
        let address = null;
        let mapUrl = null;
        if (mapLinks.length) {
          mapUrl = mapLinks[0];
          const geo = await resolveMap(mapUrl);
          // Грубая точка карт-ссылки (12.24/109.19, «центр города» тегом) — это не
          // площадка, а город: пин увёл бы карточку на километры в сторону. Такую
          // точку отбрасываем, адрес оставляем — дальше решают геокодер/зона/фолбэк.
          if (usableSourcePin(geo.lat, geo.lng)) {
            lat = geo.lat;
            lng = geo.lng;
          } else if (geo.lat != null && geo.lng != null) {
            console.log(`  [гео-грубый] карт-ссылка ${title.slice(0, 40)}: ${geo.lat},${geo.lng}`);
          }
          address = geo.address || null;
        }
        // Адрес через LLM: понимает любой эмодзи (📍📌🗺️…) и просто упоминания места;
        // при ошибке/без ключа — fallback на regex. ПРИОРИТЕТ: адрес из ссылки на
        // карту (resolveMap, точный адрес Google) — он не должен затираться LLM.
        const llmAddr = await extractAddressLLM(post.text, ch.city);
        const llmOrRegex = cleanAddress(llmAddr?.address) || extractAddress(post.text, ch.city) || null;
        address = cleanAddress(address) || llmOrRegex || null;
        // «Адрес» = название города («📍 Нячанг») — это не адрес: поле пустое, пин даёт геокодер/фолбэк.
        if (isCityAddress(address, ch.city)) address = null;
        // Если адреса нет, но координаты есть — обратный геокодинг (fallback)
        if (!address && lat != null && lng != null) {
          address = await reverseGeocode(lat, lng);
        }
        // Координаты: только из карты или геокодом. Центр города НЕ подставляем.
        if ((lat == null || lng == null) && address) {
          const g = await geocode(address, ch.city, ch.country, ch.fallback);
          if (g) { lat = g.lat; lng = g.lng; }
        }
        // Адрес из карты не геокодировался, но LLM нашёл другой (например, с улицей) — пробуем его
        if ((lat == null || lng == null) && llmOrRegex && llmOrRegex !== address) {
          const g = await geocode(llmOrRegex, ch.city, ch.country, ch.fallback);
          if (g) { lat = g.lat; lng = g.lng; address = llmOrRegex; if (isCityAddress(address, ch.city)) address = null; }
        }
        // Сырые координаты в адресе («16.0428842,108.2518050» — Google ?q=...):
        // это ТОЧНОЕ место, геокодить/зонировать не нужно.
        if ((lat == null || lng == null) && address) {
          const cm = address.match(/([-+]?\d{1,3}\.\d{3,})\s*[,;]\s*([-+]?\d{1,3}\.\d{3,})/);
          if (cm) {
            const clat = parseFloat(cm[1]);
            const clng = parseFloat(cm[2]);
            if (Math.abs(clat) <= 90 && Math.abs(clng) <= 180) {
              lat = clat;
              lng = clng;
              console.log(`  [координаты из адреса] ${title.slice(0, 45)}`);
            }
          }
        }
        // Плюс-код (Open Location Code) в адресе или тексте поста — ТОЧНАЯ точка
        // (≤14 м). Короткий код («752W+6C6») восстанавливается от центра города,
        // чужой код (>60 км от опоры) отбрасывается. Без этой ветки геокодер молчал
        // и пин падал на центровую константу: 10 карточек «Lotus Arena» Нячанга
        // (запуски 1926–1927) правились руками по плюс-коду из их же адресов.
        if ((lat == null || lng == null) && (address || post.text)) {
          const pc = plusCodeFromText(`${address || ''} ${post.text || ''}`, ch.fallback?.lat, ch.fallback?.lng);
          if (pc) {
            lat = pc.lat;
            lng = pc.lng;
            console.log(`  [плюс-код] ${pc.code} ${title.slice(0, 45)} → ${pc.lat},${pc.lng}`);
          }
        }
        // Зона города: точного адреса нет или он не геокодировался, но текст
        // указывает на часть города («север Нячанга», «южный пляж», «район
        // My Gia») — ставим якорные координаты зоны, а не центр города.
        // Текст для анализа: адрес (если есть) + пост.
        if (lat == null || lng == null) {
          // findEventZone (а не findCityZone): зону `center` он НЕ применяет — её якорь
          // это конкретное здание (Neverland, 40 Hồng Bàng), а слово «центр» ловится
          // в любом посте («📍 Нячанг | Кафе PRIME | Центр» → пин у Neverland, 1.2 км
          // от кафе). Без зоны карточка уходит на центр города — это честнее.
          const zone = findEventZone(ch.city, { address, title, description: post.text });
          if (zone) {
            lat = zone.lat;
            lng = zone.lng;
            console.log(`  [зона: ${zone.zone}] ${title.slice(0, 45)} | ${(address || post.text).slice(0, 40)}`);
          }
        }
        // Если зона не найдена — ставим центр города:
        // событие видно на карте, а в карточке будет «место уточнить у организатора».
        if (lat == null || lng == null) {
          lat = ch.fallback.lat;
          lng = ch.fallback.lng;
        }

        // Цена через LLM; если LLM недоступен — fallback на regex parsePrice
        let p = await extractPrice(post.text, ch.city);
        if (!p) {
          const rp = parsePrice(post.text);
          // Валюта в тексте не названа: для Вьетнама суммы от 1000 — это донги
          // (200000 VND), поэтому код берём из города. Мелкие суммы (200/500)
          // неоднозначны — оставляем валюту пустой, а не выдумываем.
          const vn = /^(нячанг|дананг|нha.?trang|da.?nang)/i.test(String(ch.city || ''));
          const fallbackCurrency = rp != null && rp >= 1000 && vn ? 'vnd' : null;
          if (rp != null) p = { price: rp, currency: fallbackCurrency, free: false, donation: false };
        }
        // Категория: LLM точнее в спорных случаях; при ошибке/без ключа — старая логика
        const llmCat = await extractCategory(post.text, ch.city);
        // Время: LLM понимает «9pm»; при ошибке/без ключа — старый regex
        const llmTime = await extractTime(post.text);
        const website = `https://t.me/${post.pid}`;

        const startTime = llmTime?.start_time || when.time || null;
        const endTime = llmTime?.end_time || null;
        // Ночное событие (17:00 → 04:00): конец наступает на СЛЕДУЮЩИЙ день. Без end_date
        // карточка показывает конец раньше начала (кейс 5fbb63f2 Нячанг, 23.10.2026).
        let endDate = null;
        if (when.end_date && when.end_date > when.date) {
          // Явный диапазон дат поста («🗓 5-8 января» → end_date 08.01, карточка 3ddbe91c)
          endDate = when.end_date;
        }
        if (!endDate && startTime && endTime && endTime < startTime) {
          const d = new Date(`${when.date}T00:00:00Z`);
          d.setUTCDate(d.getUTCDate() + 1);
          endDate = d.toISOString().slice(0, 10);
        }

        const row = {
          title: cleanCardText(title),
          title_ru: cleanCardText(title),
          description: cleanCardText(cleanText).slice(0, 3000),
          description_ru: cleanCardText(cleanText).slice(0, 3000),
          source_lang: 'ru',
          language: 'ru',
          start_date: when.date,
          end_date: endDate,
          start_time: startTime,
          // 1544: последний сборщик без общего стража окончания — LLM-время могло дать
          // «19:00 → 19:00» или дневной «конец раньше начала» (он уезжал в end_date +1).
          end_time: cleanEndTime({ start_date: when.date, start_time: startTime, end_date: endDate, end_time: endTime }),
          city: ch.city,
          address,
          lat,
          lng,
          category_id: llmCat || pickCategory(post.text),
          website,
          contact_telegram: tgMain || textContacts.telegram,
          contact_whatsapp: textContacts.whatsapp,
          contact_phone: textContacts.phone,
          contact_email: textContacts.email,
          contact_instagram: textContacts.instagram,
          photos: await persistTgPhotos(post.photos ? post.photos.slice(0, 3) : []),
          // free=true → price=0 («Бесплатно» на карточке); donation — отдельно (price остаётся null)
          price: p?.free ? 0 : (p?.price ?? null),
          currency: cleanCurrency(p?.currency),
          donation: !!p?.donation,
          status: 'moderation',
          source_type: 'collector',
        };

        // Пост уже собран на эту дату под любым названием (LLM переводит заголовок
        // по-разному, поэтому ключ title|start_date такие пары не ловит) — пропуск.
        // Регулярные посты (каждую среду) дают другую дату и проходят.
        if (row.website && siteDates.get(String(row.website).trim())?.has(String(row.start_date))) {
          console.log(`  - пост уже собран на ${row.start_date}: ${title.slice(0, 40)} — ${row.website}`);
          continue;
        }

        const { error } = DRY_RUN ? { error: null } : await db.from('events').insert(row);
        if (error) {
          console.error(`  Ошибка вставки «${title.slice(0, 40)}»: ${error.message}`);
        } else {
          inserted++;
          seen.add(key);
          if (!byCityDate.has(cdKey)) byCityDate.set(cdKey, []);
          byCityDate.get(cdKey).push({ title, time: row.start_time ? String(row.start_time).slice(0, 5) : null });
          if (row.website) {
            const w = String(row.website).trim();
            sites.add(w);
            if (!siteDates.has(w)) siteDates.set(w, new Set());
            siteDates.get(w).add(String(row.start_date));
          }
          const lk = sameTitleKey(title, ch.city);
          if (!liveByTitle.has(lk)) liveByTitle.set(lk, []);
          liveByTitle.get(lk).push({
            id: null,
            title,
            start_date: when.date,
            end_date: null,
            recurrence: null,
            website,
            status: 'moderation',
            city: ch.city,
          });
          console.log(`  ${DRY_RUN ? '[dry] +' : '+'} ${title.slice(0, 45)} | ${when.date} ${when.time || ''} | ${ch.city} | ${row.category_id}${tgMain ? ' | ' + tgMain : ''}${textContacts.whatsapp ? ' | wa:' + textContacts.whatsapp : ''}${address ? ' | ' + address.slice(0, 40) : ''}`);
        }
      }
    }
  }

  console.log(`Готово: добавлено ${inserted}.`);
}

if (process.env.COLLECT_TG_NO_RUN !== '1') {
  main().catch((e) => {
  if (isQuotaError(e)) quotaSkip();
    console.error('Критическая ошибка:', e.message);
    process.exit(1);
  });
}
