// Регулярные (повторяющиеся) события: правило повтора в events.recurrence.
// null/отсутствует = разовое событие.
// {freq:'daily'} = каждый день.
// {freq:'weekly', days:[1,3,5]} = еженедельно по дням (1=Пн … 7=Вс, ISO).
// start_date = первое вхождение, end_date = последнее (пусто = бессрочно).
import type { TFunction } from 'i18next';
import type { Recurrence } from './types';
import { formatDate, todayIso } from './dates';

/** ISO-дата (YYYY-MM-DD) -> день недели по ISO: 1=Пн … 7=Вс */
export function isoDayOfWeek(iso: string): number {
  const js = new Date(iso + 'T00:00:00').getDay();
  return js === 0 ? 7 : js;
}

/**
 * Горизонт серии: end_date учитывается только пока он в будущем.
 *
 * Питфол (класс «зомби», запуск 982): у регулярки end_date часто приходит из
 * ОКНА ОБЪЯВЛЕНИЯ источника (сборщик ставил дату последнего анонса), а не из
 * конца серии. Раньше поиск следующей даты останавливался на прошедшем
 * end_date и карточка была active в базе, но НЕ на карте — выглядела как
 * потерянная. Прошедший end_date у регулярки считаем «серия без окончания».
 */
export function seriesHorizon(endDate: string | null | undefined, todayIsoDate: string): string {
  return endDate && endDate >= todayIsoDate ? endDate : addDaysIso(todayIsoDate, 90);
}

/** Проходит ли регулярное событие в конкретную дату (ISO). Только для событий с recurrence. */
export function recurrenceMatchesDate(
  ev: { recurrence?: Recurrence | null; start_date: string; end_date?: string },
  isoDate: string,
): boolean {
  const r = ev.recurrence;
  if (!r) return false;
  if (isoDate < ev.start_date) return false;
  if (ev.end_date && isoDate > ev.end_date && ev.end_date >= todayIso()) return false;
  if (r.freq === 'daily') return true;
  return (r.days ?? []).includes(isoDayOfWeek(isoDate));
}

/** +N дней к ISO-дате (Date.UTC нормализует переполнение месяца/года) */
export function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Ближайшее БУДУЩЕЕ вхождение события (единый источник правды):
 * для recurring — по правилу повтора от max(start_date, today) вперёд
 * (горизонт end_date или +90 дней от today для бессрочных серий; не
 * найдено — fallback на start_date); для разового — start_date как есть.
 * Зеркальная копия логики — nextOccurrenceDate в scripts/seo-prerender.mjs
 * (JSON-LD startDate): при изменении править оба файла.
 */
export function nextOccurrenceDate(
  ev: { recurrence?: Recurrence | null; start_date?: string; end_date?: string | null },
  todayIsoDate: string,
): string {
  const r = ev.recurrence;
  const first = ev.start_date;
  if (!r || !first) return first || todayIsoDate;
  const from = first > todayIsoDate ? first : todayIsoDate;
  const horizon = seriesHorizon(ev.end_date, todayIsoDate);
  let d = from;
  let guard = 0;
  while (d <= horizon && guard < 10000) {
    if (r.freq === 'daily') return d;
    if ((r.days ?? []).includes(isoDayOfWeek(d))) return d;
    d = addDaysIso(d, 1);
    guard += 1;
  }
  return first;
}

/**
 * Ключ сортировки списка «ближайшие» — ТОЛЬКО для сортировки, не для подписи.
 *
 * Запуск 1482: «Лента» открывалась на 30 карточках, начавшихся в октябре.
 * У НЕрегулярного события, которое уже идёт (start_date в прошлом, end_date
 * в будущем), nextOccurrenceDate отдаёт start_date, поэтому длинные программы
 * («Free Digital Skills» 26.10 → 31.01.2027, «Книжный клуб» 27.10 → 30.06.2027)
 * вставали выше сегодняшних — класс 75 живых карточек. Здесь такие карточки
 * получают сегодняшний ключ, а дату на карточке по-прежнему печатает
 * nextOccurrenceDate (реальный старт, с приставкой «с» в списке).
 */
export function upcomingSortKey(
  ev: { recurrence?: Recurrence | null; start_date?: string; end_date?: string | null },
  todayIsoDate: string,
): string {
  const occ = nextOccurrenceDate(ev, todayIsoDate);
  if (ev.recurrence) return occ;
  const first = ev.start_date;
  if (!first || first >= todayIsoDate) return occ;
  const last = ev.end_date || first;
  return last >= todayIsoDate ? todayIsoDate : occ;
}

/**
 * Событие ЗАВЕРШИЛОСЬ: последний день в прошлом и у серии больше нет будущих
 * вхождений. Разовое — последний день `end_date || start_date`; регулярное —
 * только когда nextOccurrenceDate тоже отдаёт прошедшую дату (у серии с
 * прошедшим end_date горизонт +90 дней, т.е. бессрочная — не завершена).
 * Нужен для отсева из списка/маркеров/счётчика: карточка может остаться active
 * в базе (архивацию делает сбор), но выдавать её как предстоящее нельзя —
 * иначе прошедшие занимают первые позиции «Ближайших событий».
 */
export function isFinishedEvent(
  ev: { recurrence?: Recurrence | null; start_date: string; end_date?: string | null },
  todayIsoDate: string,
): boolean {
  const last = ev.end_date || ev.start_date;
  if (!last || last >= todayIsoDate) return false;
  if (ev.recurrence) return nextOccurrenceDate(ev, todayIsoDate) < todayIsoDate;
  return true;
}

/** Человеческий текст повтора для карточки/списка; null — разовое событие. */
export function recurrenceLabel(
  ev: { recurrence?: Recurrence | null; end_date?: string },
  lang: 'ru' | 'en',
  t: TFunction,
): string | null {
  const r = ev.recurrence;
  if (!r) return null;
  let base: string;
  if (r.freq === 'daily') {
    base = t('card.recurrenceDaily');
  } else {
    const days = t('weekdaysShort', { returnObjects: true }) as string[];
    const names = (r.days ?? []).map((d) => days[d - 1] ?? '').filter(Boolean);
    base = t('card.recurrenceWeekly', { days: names.join(', ') });
  }
  if (ev.end_date) {
    base += ' ' + t('card.recurrenceUntil', { date: formatDate(ev.end_date, lang) });
  }
  return base;
}
