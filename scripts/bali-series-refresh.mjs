// Ветка refresh дат для Балифорума (запуск 1892, корень «recurrence-зомби» 1891):
// карточка с тем же слагом уже в базе, а start_date/end_date/recurrence у неё
// остались от ПЕРВОГО сбора — у многодневных серий ленты eventDates сдвигаются,
// а сборщик такие записи просто отбрасывал (`skipped`), поэтому серия навсегда
// застывала на старых датах. Функция чистая: по карточке и ленте решает, какие
// поля обновить. Правила:
//  - начало двигаем ТОЛЬКО вперёд (лента ушла на следующую дату серии), назад — никогда;
//  - конец диапазона — только вперёд (серию продлили);
//  - правило повтора ставим, только если оно есть у ленты; снимать правило нельзя
//    (иначе archive-past снимет живое регулярное событие);
//  - время меняем только при сдвиге начала (время первого сбора относится к старой дате).
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const day = (v) => (v ? String(v).slice(0, 10) : null);

const sameRec = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

export function seriesRefreshPatch(card, feed) {
  if (!card || !feed || !card.id) return null;
  const cs = day(card.start_date);
  const fs = day(feed.start_date);
  if (!DAY_RE.test(fs || '')) return null;
  if (cs && !DAY_RE.test(cs)) return null;

  const patch = {};
  let moved = false;
  if (cs && fs > cs) {
    patch.start_date = fs;
    moved = true;
  } else if (cs && fs < cs) {
    return null; // лента «моложе» карточки — назад не двигаем
  }

  const ce = day(card.end_date);
  const fe = day(feed.end_date);
  if (moved) {
    if (fe !== ce) patch.end_date = fe;
  } else if (fe && fe > (ce || '')) {
    patch.end_date = fe;
  }

  if (!sameRec(card.recurrence, feed.recurrence) && feed.recurrence) {
    patch.recurrence = feed.recurrence;
  }

  if (!Object.keys(patch).length) return null;
  if (moved) {
    patch.start_time = feed.start_time ?? null;
    patch.end_time = feed.end_time ?? null;
  }
  return patch;
}

export default seriesRefreshPatch;
