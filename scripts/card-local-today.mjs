// Локальная «сегодня» карточки для статического пререндера.
//
// Зачем: `seo-prerender.mjs` считает TODAY_ISO как UTC-дату СБОРКИ. Слоты
// rebuild — 05:10Z и 17:50Z, поэтому сборка в 17:50Z/21:32Z несёт UTC-дату
// ПРЕДЫДУЩЕГО местного дня, и регулярная карточка печатает вчерашнюю дату
// (класс 1414: 33 из 73 карточек, окно 00:00–08:10 МСК ежедневно).
//
// Одна общая зона (например Бали) не годится: вечером 11.12 карточки Кипра
// получили бы 12.12. Правильно — брать дату в поясе САМОГО города карточки.
// Функция детерминирована: при фиксированном моменте сборки результат один.

const ZONE_BY_CITY = [
  // Кипр — Europe/Nicosia (EET/EEST, UTC+2/+3)
  [/кипр|cyprus|nicosia|никоси|limassol|лимасол|larnaca|ларнак|paphos|пафос|ayia|ая-?нап|protaras|протарас|paralimni|паралимни|famagusta|фамагуст|пафос|dherynia|дерин/i, 'Europe/Nicosia'],
  // Бали — Asia/Makassar (WITA, UTC+8)
  [/bali|бали|ubud|убуд|canggu|чангу|seminyak|семиньяк|sanur|санур|denpasar|денпасар|kuta|кута|nusa|нуса|pecatu|печату|tabanan|табанан|kerobokan|керобокан|uluwatu|улувату|jimbaran|джимбаран|amed|амед|lovina|ловина|sidemen|сидемен|tegallalang|тегалаланг/i, 'Asia/Makassar'],
  // Вьетнам — Asia/Ho_Chi_Minh (UTC+7)
  [/дананг|да-?нанг|da-? ?nang|нячанг|ня-?чанг|nha-? ?trang|hoi an|хой ?ан|vietnam|вьетнам/i, 'Asia/Ho_Chi_Minh'],
  // Москва/РФ — Europe/Moscow (UTC+3)
  [/москв|moscow|росси|russia/i, 'Europe/Moscow'],
];

const FALLBACK_ZONE = 'Europe/Moscow';

/** IANA-пояс для метки города карточки (по подстроке, без учёта регистра). */
export function cityZone(city) {
  const s = String(city || '');
  for (const [re, zone] of ZONE_BY_CITY) if (re.test(s)) return zone;
  return FALLBACK_ZONE;
}

/** Локальная дата (YYYY-MM-DD) в поясе города на момент `nowIso`. */
export function localTodayIso(city, nowIso) {
  const d = nowIso ? new Date(nowIso) : new Date();
  if (Number.isNaN(d.getTime())) throw new Error('localTodayIso: bad instant');
  const zone = cityZone(city);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** UTC-дата момента — как считает пререндер сейчас (для сравнения/контроля). */
export function utcTodayIso(nowIso) {
  const d = nowIso ? new Date(nowIso) : new Date();
  if (Number.isNaN(d.getTime())) throw new Error('utcTodayIso: bad instant');
  return d.toISOString().slice(0, 10);
}
