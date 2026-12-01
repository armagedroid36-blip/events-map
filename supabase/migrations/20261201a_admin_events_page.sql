-- ============================================================
-- admin_events_page: СЕРВЕРНАЯ ПАГИНАЦИЯ админской таблицы событий.
--
-- Зачем (замер dot-1194, снимок 26.11.2026):
--   list_all_events() отдаёт ВСЕ события ВСЕХ статусов полными строками:
--   9427 строк × 3723 б = 33.5 МБ распаковано ≈ 7.8 МБ трафика (gzip) НА ОДНО
--   открытие вкладки «События», при том что экран рисует 20 строк
--   (PAGE_SIZE = 20, src/pages/admin/EventsTab.tsx:15) и фильтрует по статусу
--   уже в браузере. Каждая правка карточки (onChanged -> version++) перечитывает
--   те же 7.8 МБ. Это и есть остаток квоты egress, который не объясняется
--   cron-пайплайном (там максимум 0.74 ГБ/мес, см. dot-1193).
--   Серверная страница 20 строк по 17 колонкам = 9.8 КБ распаковано / 2.3 КБ трафика.
--
-- Функции АДДИТИВНЫЕ: list_all_events не удаляется и не меняется, поэтому
-- применять можно отдельно от правки фронта. Фронт (src/lib/api.ts,
-- src/pages/admin/EventsTab.tsx) переводится на эти функции следующим шагом.
-- Применять ТОЛЬКО после снятия ограничения egress (сейчас REST отдаёт 402).
-- ============================================================

create or replace function public.admin_events_page(
  p_limit  int  default 20,
  p_offset int  default 0,
  p_status text default null,
  p_search text default null
)
returns table (
  id uuid,
  title text,
  title_ru text,
  title_en text,
  city text,
  country text,
  start_date date,
  end_date date,
  start_time time,
  end_time time,
  status text,
  category_id text,
  price numeric,
  currency text,
  source_type text,
  owner_id uuid,
  recurrence jsonb,
  -- контакты: строка таблицы админки их рисует (EventsTab:245-251), без них
  -- после перехода на пагинацию контактная строка исчезнет молча (гейт dot-1195)
  contact text,
  contact_telegram text,
  contact_whatsapp text,
  contact_email text,
  contact_phone text,
  contact_instagram text,
  total_count bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit  int := greatest(1, least(coalesce(p_limit, 20), 200));
  v_offset int := greatest(0, coalesce(p_offset, 0));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not is_admin() then
    raise exception 'Permission denied';
  end if;

  return query
    select e.id, e.title, e.title_ru, e.title_en, e.city, e.country,
           e.start_date, e.end_date, e.start_time, e.end_time,
           e.status, e.category_id, e.price, e.currency,
           e.source_type, e.owner_id, e.recurrence,
           e.contact, e.contact_telegram, e.contact_whatsapp,
           e.contact_email, e.contact_phone, e.contact_instagram,
           count(*) over() as total_count
      from public.events e
     where (p_status is null or e.status = p_status)
       and (v_search is null
            or e.title ilike '%' || v_search || '%'
            or coalesce(e.city, '') ilike '%' || v_search || '%')
     order by e.start_date desc nulls last, e.id
     limit v_limit offset v_offset;
end;
$$;

revoke all on function public.admin_events_page(int, int, text, text) from public;
grant execute on function public.admin_events_page(int, int, text, text) to authenticated;

-- Одна карточка целиком (для редактора правки): вместо list_all_events при открытии формы.
create or replace function public.admin_event_by_id(p_id uuid)
returns setof events
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Permission denied';
  end if;
  return query select * from public.events where id = p_id;
end;
$$;

revoke all on function public.admin_event_by_id(uuid) from public;
grant execute on function public.admin_event_by_id(uuid) to authenticated;
