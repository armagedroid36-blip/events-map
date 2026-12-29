// Правила автопроверки событий (без LLM): мат, запрещённые темы, обязательные поля.
// Быстрый и бесплатный первый фильтр перед LLM-судьёй (см. moderation-llm.mjs).
//
// Вердикт правил:
//   reject — грубое нарушение (мат, криминал, аморальное) → публиковать нельзя
//   review — сомнительно или не хватает обязательных данных → оставить человеку
//   pass   — возражений нет, передать в LLM-проверку
//
// Экспорт: checkRules(ev) -> { verdict, flags[], reason }

import { clipText } from './text-safe.mjs';

// --- Мат и оскорбления -------------------------------------------------------
// Корни, которые безопасно искать подстрокой: слова с такими началами — мат.
// ВАЖНО: проверять новые корни на всей базе (node scripts/check-moderation-rules.mjs),
// иначе ложные срабатывания бьют по нормальным событиям. Уже ловили:
//   «блят» → расслаБЛЯТься, углуБЛЯТь;  «ебат» → ДЕБАТы;  «манда» → МАНДАрин
const MAT_PREFIX = [
  // русский: только однозначные начала слов
  'хуй', 'хуя', 'хую', 'хуё', 'хуе', 'хуи', 'пизд', 'бляд', 'заеб', 'выеб',
  'уебищ', 'долбоеб', 'охуе', 'ахуе', 'нахуй', 'похуй', 'мудак', 'мудил',
  'гандон', 'гондон', 'залуп', 'шлюх', 'сучар', 'пидор', 'пидар', 'педик',
  'мраз', 'падл', 'гнид',
];

// Слова целиком (по границам слова): ловим только как отдельное слово,
// чтобы не поймать «дебаты», «углублять», «мандарин», «класс»
const MAT_WORD = [
  'сука', 'суки', 'бля', 'блят', 'блять', 'блядь', 'манда', 'хер',
  'шлюха', 'проститутка', 'ебать', 'ебаться', 'ебаный', 'ебаная', 'ебаные',
  'ебало', 'ебал', 'ебет', 'ебут', 'ебуч', 'ебану', 'ебище', 'наеб', 'отъеб',
  'въеб', 'уеб', 'епта',
];

// Мелкие оскорбления в индонезийском/английском — тоже мат
const MAT_EN = [
  'fuck', 'fucked', 'fucking', 'fucker', 'motherfuck', 'shit', 'bitch',
  'bitches', 'cunt', 'asshole', 'dickhead', 'bastard', 'whore', 'slut',
  'pussy', 'retard', 'nigger', 'nigga',
];

const MAT_ID = ['kontol', 'memek', 'ngentot', 'pepek', 'bangsat', 'goblok', 'tolol', 'anjing lu', 'babi lu'];

// --- Запрещённые темы --------------------------------------------------------
// re — регулярка, flag — метка, verdict — что делать, why — пояснение человеку.
const TOPIC_RULES = [
  {
    flag: 'adult',
    verdict: 'reject',
    why: 'контент 18+',
    // Возрастной рейтинг «18+» сам по себе НЕ нарушение (киноклуб, хоррор) —
    // ловим только явный взрослый контент.
    re: /\bxxx\b|эротич|erotic|adults?\s*only|18\s*\+\s*only|\bдля взрослых\b|эскорт|escort\s*(service|girl)|стриптиз|striptease|onlyfans|вебкам|webcam\s*(girl|model)|интим[- ]?услуг|секс[- ]?услуг|sex\s*club|soapland|nuru\s*massage|happy\s*ending|проститут/i,
  },
  {
    flag: 'drugs',
    verdict: 'reject',
    why: 'наркотики',
    // «Закладки для книг» на мастер-классе — не наркотик (кейс 04723603, 30.12):
    // корень «закладк» ловим только вне книжного контекста.
    re: /наркотик|мефедрон|амфетамин|кокаин|марихуан|закладк(?![\p{L}]*\s+(?:для\s+)?(?:книг|книж|блокнот|страниц|тетрад|бумаг))|mdma|cocaine|\bmeth\b|lsd\b|psychedelic\s*substance|drugs?\s*(for\s*sale|delivery)|shrooms?\s*for\s*sale|magic\s*mushroom\s*(delivery|shop)/iu,
  },
  {
    flag: 'weapons',
    verdict: 'reject',
    why: 'оружие',
    re: /\bоружие\b|огнестрел|weapons?\s*for\s*sale|firearm|ammunition|\bammo\b|gun\s*(shop|sale)/i,
  },
  {
    flag: 'gambling',
    verdict: 'reject',
    why: 'азартные игры',
    re: /казино|\bcasino\b|casino\s*(bonus|online)|слоты\b|slot\s*machine|букмекер|betting\s*(site|bonus)|ставки на спорт|1xbet|pin-?up\s*casino|poker\s*tournament|покерный турнир/i,
  },
  {
    flag: 'scam',
    verdict: 'reject',
    why: 'признаки мошенничества',
    re: /пассивн[ыо][йм]\s*доход|гарантированн[ыа][йя]\s*(доход|прибыл)|удво(им|ить)\s*депозит|крипто[- ]?сигнал|forex\s*сигнал|бинарные опционы|финансовая пирамида|хайп[- ]?проект|инвестиц\w*\s*(от\s*)?\d+\s*%|заработок\s*от\s*\d+|быстрый\s*заработок/i,
  },
  {
    flag: 'illegal',
    verdict: 'reject',
    why: 'запрещённый законом контент',
    re: /продам\s*документ|купить\s*(диплом|паспорт|визу)|поддельн\w*\s*документ|подделка\s*документ|обнал\b|продаж[аи]\s*(базы|данных)|слив\s*базы/i,
  },
  {
    flag: 'hate',
    verdict: 'reject',
    why: 'вражда/экстремизм',
    re: /\b(наци|фашист|зыг|neonazi|nazi\s*(party|rally))\b|экстремист|призыв\w*\s*к\s*насили|сжигай|убивай/i,
  },
  {
    flag: 'politics',
    verdict: 'review',
    why: 'политическая тема',
    // «Протест» само по себе — не политика («организм протестует»): нужен
    // политический контекст. Протестировать/протестант тоже исключены.
    re: /(?<![\p{L}])(митинг\w*|предвыборн\w*|агитац\w*|пропаганд\w*|протестн\w*\s+акци\w*|протест\w*\s+против\s+(власт|правительств|режим)|политическ\w*\s+(партия|акция|митинг)|сект[аыуе]\b|религиозн\w*\s+проповед\w*)/iu,
  },
  {
    flag: 'spam',
    verdict: 'review',
    why: 'похоже на рекламу, а не событие',
    // «промокод» и «скидка N%» из правила УБРАНЫ (29.12.2026): у Балифорума
    // в описании законного вечера стоит партнёрский промокод («Используй
    // промокод BALIFORUM, чтобы получить скидку 10%»), и правило слало карточку
    // в review НАВСЕГДА — LLM-судья к ней даже не подходил (review по правилам
    // короткозамыкает модель). Признак рекламы — призыв к действию (подпишись,
    // переходи по ссылке), а не сам код скидки в описании события.
    re: /подпишись|переходи по ссылке|жми на ссылку|купи\s*(сейчас|сразу)|заказать\s*(сейчас|здесь)|розыгрыш\s*(денег|денежных)/i,
  },
];

// --- Кипр: не для туристов ---------------------------------------------------
// На кипрской афише оставляем только события, интересные туристу/экспату.
// Политика/госвласть, деловые конференции, внутренние дела местного сообщества
// туристу не нужны. Правило работает ТОЛЬКО для событий Кипра.
//
// Текст перед проверкой нормализуется: NFD → снять диакритику (U+0300–U+036F)
// → lowercase → финальная греческая сигма ς→σ. Без этого «Δήμου»/«Συμβουλίου»
// с тоносом и заглавными не совпадают с греческими корнями.
// ВАЖНО: в JS \w — только латиница/цифры, кириллицу и греческий он не берёт,
// поэтому продолжения слов — \p{L}* (и флаг u обязателен).
const CYPRUS_NOT_TOURIST = [
  {
    group: 'политика/госвласть',
    // κομματ- = партия: после снятия диакритики «κομμάτια» (куски) даёт то же
    // «κομματια», поэтому берём только партийные формы, а не голый корень
    // δημαρχ- и πολιτικ- вынесены в правило «только название» ниже: в ОПИСАНИИ
    // «Ο Δήμαρχος … σας προσκαλούν» — организатор (мэрия), а «πολιτική» = политика/курс
    re: /(?<!\p{L})(?:βουλευτ\p{L}*|κομματ(?:α(?!ι)|οσ|ων|ικ\p{L}*)|υπουργ\p{L}*|πρωθυπουργ\p{L}*|ψηφοφορ\p{L}*|λαικη\s+συνελευση|εκλογ\p{L}*|αιρετ\p{L}*\s+αρχ\p{L}*)/iu,
  },
  {
    group: 'политика/госвласть',
    // «мэр/πολιτική/мунсовет/заседание» — только в НАЗВАНИИ: в описании это
    // организатор-мэрия («Ο Δήμαρχος … σας προσκαλούν»), «πολιτική» = курс/политика
    desc: false,
    re: /(?<!\p{L})(?:δημαρχ\p{L}*|πολιτικ\p{L}*|δημοτικ\p{L}*\s+(?:συμβουλ\p{L}*|συνεδρ\p{L}*)|συνεδριασ\p{L}*)/iu,
  },
  {
    group: 'политика/госвласть',
    // рус. «мэр / муниципальный совет / самоуправление» — только в НАЗВАНИИ: в описании
    // это приглашение мэрии («Мэр, заместитель мэра и остальные члены Муниципального
    // совета Strovolos приглашают…», карточка 59567306) — та же логика, что у греч. δήμαρχος.
    desc: false,
    re: /(?<!\p{L})(?:мэр\p{L}*|муниципальн\p{L}*\s+совет\p{L}*|совет\p{L}*\s+муниципалитет\p{L}*|самоуправлени\p{L}*)(?!\p{L})/iu,
  },
  {
    group: 'политика/госвласть',
    re: /(?<!\p{L})(?:депутат\p{L}*|выбор(?:ы|ов|ам|ах|ами)|голосовани\p{L}*|парти(?:я|и|ю|й|ей|ям|ях)|митинг\p{L}*|протестн\p{L}*\s+акци\p{L}*|пикет\p{L}*|референдум\p{L}*|законопроект\p{L}*|при[её]м\p{L}*\s+граждан|встреч\p{L}*\s+с\s+депутат\p{L}*|молод[её]жн\p{L}*\s+совет\p{L}*|общественн\p{L}*\s+слушан\p{L}*|сесси\p{L}*\s+совет\p{L}*)(?!\p{L})/iu,
  },
  {
    group: 'политика/госвласть',
    // «полит*» по-русски — только в НАЗВАНИИ: в описании «политика» = курс/отрасль
    // («рассматриваются политика и прогнозы для кипрской экономики»)
    desc: false,
    re: /(?<!\p{L})политик\p{L}*(?!\p{L})/iu,
  },
  {
    group: 'политика/госвласть',
    // «deputy» голым словом ловило «Deputy Ministry of Tourism» в подписи
    // «Verified through the Deputy Ministry of Tourism's official runners' guide»
    // у спортивных событий (APHRODITE21@POLIS): это туристическое ведомство, не политика.
    // Только «deputy minister / deputy of parliament» — там уже персона-политик.
    re: /(?<![a-z\d])(?:deputy\s+(?:minister|of\s+parliament)|mp|parliament\p{L}*|election\p{L}*|protest|rally|party\s+meeting|youth\s+council)(?![a-z\d])|council\s+(?:session|meeting)|public\s+hearing|referendum/iu,
  },
  {
    group: 'политика/госвласть',
    // англ. «mayor / municipal council» — только в НАЗВАНИИ: в описании это приглашение
    // мэрии (та же логика, что у рус. «мэр» и греч. δήμαρχος). Живой кейс 59567306:
    // description_en «The Mayor … the Members of the Municipal Council of Strovolos invite you…».
    desc: false,
    re: /(?<![a-z\d])(?:mayor|municipal\s+council)(?![a-z\d])/iu,
  },
  {
    group: 'деловое/профессиональное',
    // В ОПИСАНИИ не применять: business/cbc/конференция — общие слова в длинном тексте
    desc: false,
    re: /конференц\p{L}*|(?<![a-z])conference\p{L}*|summit|саммит\p{L}*|нетворкинг\p{L}*|networking|бизнес\p{L}*|(?<![a-z])business\p{L}*|(?<![a-z])tax(?:es|ation)?(?![a-z])|налогов\p{L}*|real\s+estate|недвижим\p{L}*|fintech|финтех\p{L}*|(?<![a-z])start(?:\s|-)?up|стартап\p{L}*|professional\s+services|(?<![a-z])invest(?:s|ed|ing|ment|ments|or|ors)?(?![a-z])|инвест\p{L}*|entrepreneur\p{L}*|предпринимател\p{L}*|coaching|коучинг\p{L}*|award\s+ceremony|церемони\p{L}*\s+награжден\p{L}*|chamber\s+of\s+commerce|(?<![a-z])cbc(?![a-z])|чембер\p{L}*|product\s+ecosystem|экосистем\p{L}*\s+продукт\p{L}*/iu,
  },
  {
    group: 'местное сообщество',
    re: /blood\s+drive|донорск\p{L}*|αιμοδοσ\p{L}*|parenting|родительств\p{L}*|школьн\p{L}*\s+конкурс\p{L}*|school\s+contest|цифровых\s+навык\p{L}*|digital\s+skills|55\+|пенсионер\p{L}*|(?<![a-z])residents(?![a-z])|(?<!\p{L})резидент\p{L}*|для\s+жителей|творческ\p{L}*\s+лагер\p{L}*|creative\s+camp/iu,
  },
  {
    group: 'местное сообщество',
    // Заседание общинного совета / community council, hall, centre — только в НАЗВАНИИ:
    // в ОПИСАНИИ это чаще МЕСТО сбора («Место сбора — у здания общинного совета,
    // площадь Sofokli Poyiatzi, 1», карточка 80b7c0b5 ретроавтобус по деревням) —
    // такая примета площадки не делает событие «не для туристов».
    desc: false,
    re: /общин\p{L}*\s+(?:собрани\p{L}*|совет\p{L}*|сход\p{L}*|центр\p{L}*)|community\s+(?:council|meeting|assembly|board|centre|center|hall)/iu,
  },
];

// Исключения: темы искусства/культуры, которые НЕ считаем политикой/сообществом.
const CYPRUS_NOT_TOURIST_EXCEPTIONS = [
  /политическ\p{L}*\s+(?:театр\p{L}*|спектакл\p{L}*)/gu,
  /πολιτικ\p{L}*\s+(?:θεατρ\p{L}*|παραστασ\p{L}*)/gu,
  // «Материя и сообщество / Material and Community Exhibition» — выставка, а не дела общины
  /community\s+(?:art\s+|arts\s+)?(?:exhibition|exhibit)\p{L}*/gu,
  /matter\s+and\s+community/gu,
  /матери[яи]\s+и\s+сообществ\p{L}*/gu,
];

/** Нормализация текста для кипрского правила: NFD → без диакритики → lowercase → ς→σ */
function normMatch(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Это событие Кипра? country='cyprus' ИЛИ город/название содержит Кипр/Cyprus/Κύπρος */
export function isCyprusEvent(ev) {
  const country = String(ev?.country || '').trim().toLowerCase();
  if (country === 'cyprus' || country === 'кипр') return true;
  const blob = normMatch([ev?.city, ev?.title_ru, ev?.title_en, ev?.title].filter(Boolean).join(' '));
  return /кипр|cyprus|κυπρ/.test(blob);
}

function stripCyprusExceptions(text) {
  let out = text;
  for (const re of CYPRUS_NOT_TOURIST_EXCEPTIONS) out = out.replace(re, ' ');
  return out;
}

/**
 * Найти признак «не для туристов» в названии и в описании кипрской карточки.
 * Возвращает { title, desc } — каждый null или { group, match }.
 * Вердикт reject ставим только если сработало в НАЗВАНИИ (описание → review).
 */
export function detectCyprusNotTourist(ev) {
  if (!isCyprusEvent(ev)) return { title: null, desc: null };
  const scan = (fields, isDesc = false) => {
    const text = stripCyprusExceptions(
      normMatch(fields.map((f) => ev?.[f] || '').join(' ')),
    );
    for (const rule of CYPRUS_NOT_TOURIST) {
      if (isDesc && rule.desc === false) continue;
      const m = text.match(rule.re);
      if (m) return { group: rule.group, match: m[0] };
    }
    return null;
  };
  return {
    title: scan(['title_ru', 'title_en', 'title']),
    desc: scan(['description_ru', 'description_en', 'description'], true),
  };
}

/** Убрать экранирование и лишние пробелы для анализа */
function norm(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function textOf(ev) {
  return {
    title: norm(ev.title_ru || ev.title_en || ev.title),
    desc: norm([ev.description_ru, ev.description_en, ev.description].filter(Boolean).join(' ')),
  };
}

/** Есть ли мат в строке; возвращает найденный корень или null */
function findProfanity(text) {
  const low = text.toLowerCase();
  if (!low) return null;
  for (const root of MAT_PREFIX) if (low.includes(root)) return root;
  // Слова целиком — по границам (кириллица/латиница как буквы)
  for (const w of [...MAT_WORD, ...MAT_EN, ...MAT_ID]) {
    const re = new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, 'iu');
    if (re.test(low)) return w;
  }
  return null;
}

/** Координаты пригодны для карты: числа, не нули, в допустимых пределах */
function hasValidCoords(ev) {
  const lat = Number(ev.lat);
  const lng = Number(ev.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** Дата события: 'YYYY-MM-DD' или ISO; сравнение по календарному дню */
function parseDay(value) {
  const s = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : s;
}

function todayDay() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Есть ли у события РЕАЛЬНОЕ правило повтора (та же логика, что в archive-past.mjs).
 * jsonb 'null' (JSON-null), SQL NULL и пустой объект — не правило.
 */
function hasRecurrence(rec) {
  return Boolean(rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.freq === 'string' && rec.freq);
}

/**
 * Проверить событие правилами.
 * @param {Record<string, any>} ev строка из таблицы events
 * @returns {{verdict: 'pass'|'review'|'reject', flags: string[], reason: string}}
 */
export function checkRules(ev) {
  const { title, desc } = textOf(ev);
  const flags = [];

  // 1. Мат. В названии — карточку не публикуем совсем. Только в описании —
  // отдаём человеку: там мат часто из названия фильма/пьесы («Сука-любовь»).
  const matTitle = findProfanity(title);
  if (matTitle) {
    return { verdict: 'reject', flags: ['profanity'], reason: `мат/оскорбления в названии (${matTitle})` };
  }
  const matDesc = findProfanity(desc);
  if (matDesc) {
    flags.push('profanity');
  }

  // 2. Запрещённые темы. В названии — отклоняем, только в описании — на проверку.
  let reviewReason = matDesc ? `мат/оскорбления в описании (${matDesc})` : '';
  for (const rule of TOPIC_RULES) {
    const inTitle = rule.re.test(title);
    const inDesc = !inTitle && rule.re.test(desc);
    if (!inTitle && !inDesc) continue;
    flags.push(rule.flag);
    if (rule.verdict === 'reject' && inTitle) {
      return { verdict: 'reject', flags, reason: rule.why };
    }
    if (!reviewReason) reviewReason = inTitle || rule.verdict === 'review' ? rule.why : `${rule.why} (в описании)`;
  }

  // 2b. Кипр: не для туристов. В названии — отклоняем, только в описании — на
  // проверку (концерт, где в описании упомянут муниципалитет как организатор,
  // не должен теряться).
  if (isCyprusEvent(ev)) {
    const hit = detectCyprusNotTourist(ev);
    if (hit.title) {
      flags.push('not_tourist');
      return { verdict: 'reject', flags, reason: 'не для туристов (Кипр)' };
    }
    if (hit.desc) {
      flags.push('not_tourist');
      if (!reviewReason) reviewReason = 'не для туристов (Кипр) — упоминание в описании';
    }
  }

  // 3. Обязательные поля: без них карточка не работает на карте
  const problems = [];
  if (title.length < 3) problems.push('нет названия');
  const day = parseDay(ev.start_date);
  if (!day) problems.push('нет даты');
  // Дата в прошлом — дефект только у РАЗОВОГО события. У бессрочных регулярных
  // (recurrence с freq) start_date — начало серии, а фронт считает ближайшую дату
  // от сегодня (src/lib/recurrence.ts) — архивация такие тоже не забирает
  // (archive-past.mjs). Иначе регулярное шоу с датой начала в прошлом навсегда
  // застревает: правила ставят review, moderate-events.mjs читает только
  // status='moderation' — карточка не публикуется и не архивируется.
  else if (day < todayDay() && !hasRecurrence(ev.recurrence)) problems.push('дата в прошлом');
  if (!norm(ev.city)) problems.push('нет города');
  if (!hasValidCoords(ev)) problems.push('нет координат');
  if (desc.length < 20 && !norm(ev.website)) problems.push('нет описания и ссылки');

  if (problems.length) {
    return { verdict: 'review', flags: [...flags, 'incomplete'], reason: problems.join(', ') };
  }
  if (reviewReason) {
    return { verdict: 'review', flags, reason: reviewReason };
  }
  return { verdict: 'pass', flags, reason: '' };
}

/** Текст карточки для LLM-судьи (обрезанный) */
export function eventTextForLlm(ev) {
  const { title, desc } = textOf(ev);
  return {
    title: clipText(title, 200),
    description: clipText(desc, 1200),
    city: norm(ev.city),
    address: norm(ev.address),
    category: norm(ev.category_id),
    website: norm(ev.website),
  };
}
