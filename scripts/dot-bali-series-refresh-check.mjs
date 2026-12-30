// Юнит ветки refresh дат Балифорума (scripts/bali-series-refresh.mjs, запуск 1892).
// Кейсы — реальные формы карточек класса «recurrence-зомби» (1891) и контроли.
import { seriesRefreshPatch } from './bali-series-refresh.mjs';

let ok = 0, bad = 0;
const t = (name, got, exp) => {
  const g = JSON.stringify(got), e = JSON.stringify(exp);
  if (g === e) { ok++; console.log(`ok ${name}`); }
  else { bad++; console.log(`FAIL ${name}: got ${g}, exp ${e}`); }
};

const card = (o = {}) => ({
  id: 'c1', website: 'https://baliforum.ru/events/x', start_date: '2026-12-16',
  end_date: '2026-12-16', start_time: '10:00', end_time: null, recurrence: { freq: 'daily' }, ...o,
});

// 1. серия ушла вперёд (detskiy master-klass, 92 даты) — дата и время двигаются
t('двигает дату серии вперёд', seriesRefreshPatch(card(), {
  start_date: '2026-12-30', end_date: '2026-12-30', recurrence: { freq: 'daily' }, start_time: '12:00', end_time: null,
}), { start_date: '2026-12-30', end_date: '2026-12-30', start_time: '12:00', end_time: null });

// 2. даты совпали — правки нет (идемпотентность: повторный прогон молчит)
t('совпало — null', seriesRefreshPatch(card(), card()), null);

// 3. лента «моложе» карточки — назад не двигаем (анти-регресс)
t('назад не двигает', seriesRefreshPatch(card({ start_date: '2026-12-30' }), {
  start_date: '2026-12-20', end_date: '2026-12-20', recurrence: { freq: 'daily' }, start_time: '10:00', end_time: null,
}), null);

// 4. та же дата, но серию продлили — обновляем только конец
t('удлиняет конец', seriesRefreshPatch(card({ end_date: '2026-12-27', recurrence: null }), {
  start_date: '2026-12-16', end_date: '2026-12-31', recurrence: null, start_time: '10:00', end_time: null,
}), { end_date: '2026-12-31' });

// 5. правило повтора НЕ снимаем, даже если лента его больше не даёт
t('не снимает recurrence', seriesRefreshPatch(card(), {
  start_date: '2026-12-16', end_date: '2026-12-16', recurrence: null, start_time: '10:00', end_time: null,
}), null);

// 6. правило появилось у ленты — ставим
t('ставит recurrence', seriesRefreshPatch(card({ recurrence: null }), {
  start_date: '2026-12-16', end_date: '2026-12-16', recurrence: { freq: 'weekly', days: [2, 4] }, start_time: '10:00', end_time: null,
}), { recurrence: { freq: 'weekly', days: [2, 4] } });

// 7. без id (архивная/битая строка) — не трогаем
t('без id — null', seriesRefreshPatch(card({ id: null }), {
  start_date: '2026-12-30', end_date: '2026-12-30', recurrence: { freq: 'daily' }, start_time: '10:00', end_time: null,
}), null);

// 8. битая дата ленты — null
t('битая дата ленты', seriesRefreshPatch(card(), { start_date: 'н/д', recurrence: null }), null);

console.log(`${ok}/${ok + bad}`);
process.exit(bad ? 1 : 0);
