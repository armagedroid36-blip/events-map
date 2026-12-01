-- ============================================================
-- admin_events_counts / admin_category_event_counts: СЕРВЕРНЫЕ АГРЕГАТЫ
-- для вкладок «Статистика» и «Категории».
--
-- Зачем (продолжение замера dot-1194, снимок 26.11.2026):
--   обе вкладки звали listAllEvents() — то есть 9427 полных строк (33.5 МБ
--   распаковано ≈ 7.8 МБ трафика) ради ДВУХ чисел у «Статистики»
--   (всего / предстоящих / прошедших) и счётчика событий на категорию
--   у «Категорий». Эквивалентный ответ: 1 строка (≈100 Б) и ≤30 строк.
--
-- Семантика сохранена 1:1 с клиентом (src/pages/admin/StatsTab.tsx):
--   active = (end_date ?? start_date) >= today
--   past   = (end_date ?? start_date) <  today
--   карточка без обеих дат не попадает ни туда, ни туда (в JS сравнение с
--   null даёт false), поэтому total != active + past — это ОЖИДАЕМО и так же,
--   как считал браузер. p_today приходит из браузера (todayIso()), чтобы
--   «сегодня» было локальным, а не UTC-днём сервера.
--
-- Функции АДДИТИВНЫЕ: list_all_events не трогается. Фронт переводится на них
-- с фолбэком на listAllEvents (до применения миграции вкладки работают).
-- Применять ТОЛЬКО после снятия ограничения egress (сейчас REST отдаёт 402).
-- ============================================================

create or replace function public.admin_events_counts(p_today date default null)
returns table (
  total  bigint,
  active bigint,
  past   bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := coalesce(p_today, current_date);
begin
  if not is_admin() then
    raise exception 'Permission denied';
  end if;

  return query
    select count(*)::bigint,
           count(*) filter (where coalesce(e.end_date, e.start_date) >= v_today)::bigint,
           count(*) filter (where coalesce(e.end_date, e.start_date) <  v_today)::bigint
      from public.events e;
end;
$$;

revoke all on function public.admin_events_counts(date) from public;
grant execute on function public.admin_events_counts(date) to authenticated;

-- Сколько событий привязано к каждой категории (вкладка «Категории»).
create or replace function public.admin_category_event_counts()
returns table (
  category_id text,
  total       bigint
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Permission denied';
  end if;

  return query
    select e.category_id, count(*)::bigint
      from public.events e
     where e.category_id is not null
     group by e.category_id;
end;
$$;

revoke all on function public.admin_category_event_counts() from public;
grant execute on function public.admin_category_event_counts() to authenticated;
