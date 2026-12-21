// Локальная «сегодня» для датовых посадочных («город × сегодня» и
// «город × на этой неделе»).
//
// Зачем: раньше SPA считал «сегодня» как UTC-дату браузера
// (new Date().toISOString().slice(0, 10)). В Бали/Вьетнаме это давало вчерашнюю
// дату в окне 00:00–08:00 UTC, и страница расходилась со статикой (пре-рендер
// теперь тоже берёт локальную дату города). Город → IANA-пояс:
// Бали — Asia/Makassar (UTC+8), Нячанг/Дананг — Asia/Ho_Chi_Minh (UTC+7),
// Кипр (Никосия/Лимасол/Ларнака/Пафос) — Europe/Nicosia (EET/EEST, DST учтён
// через Intl).
//
// ЗЕРКАЛО: scripts/card-local-today.mjs (cityZone/localTodayIso) — менять
// синхронно, иначе статика и SPA разойдутся по дате.
import type { CityPath } from './address';

/** IANA-пояс по метке города (подстрока, без учёта регистра). */
export function cityZone(city: string): string {
  const s = String(city || '');
  // Кипр — Europe/Nicosia (EET/EEST, UTC+2/+3)
  if (/кипр|cyprus|nicosia|никоси|limassol|лимасол|larnaca|ларнак|paphos|пафос|ayia|ая-?нап|protaras|протарас|paralimni|паралимни|famagusta|фамагуст|dherynia|дерин/i.test(s)) {
    return 'Europe/Nicosia';
  }
  // Бали — Asia/Makassar (WITA, UTC+8)
  if (/bali|бали|ubud|убуд|canggu|чангу|seminyak|семиньяк|sanur|санур|denpasar|денпасар|kuta|кута|nusa|нуса|pecatu|печату|tabanan|табанан|kerobokan|керобокан|uluwatu|улувату|jimbaran|джимбаран|amed|амед|lovina|ловина|sidemen|сидемен|tegallalang|тегалаланг/i.test(s)) {
    return 'Asia/Makassar';
  }
  // Вьетнам — Asia/Ho_Chi_Minh (UTC+7)
  if (/дананг|да-?нанг|da-? ?nang|нячанг|ня-?чанг|nha-? ?trang|hoi an|хой ?ан|vietnam|вьетнам/i.test(s)) {
    return 'Asia/Ho_Chi_Minh';
  }
  // Москва/РФ — Europe/Moscow (UTC+3)
  if (/москв|moscow|росси|russia/i.test(s)) return 'Europe/Moscow';
  return 'Europe/Moscow';
}

/** Локальная дата (YYYY-MM-DD) в поясе города на момент `now`. */
export function localTodayIso(city: string, now: Date = new Date()): string {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: cityZone(city),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** «Сегодня» для города-посадочной: локальная дата в поясе этого города. */
export function cityTodayIso(path: CityPath | string): string {
  return localTodayIso(String(path));
}
