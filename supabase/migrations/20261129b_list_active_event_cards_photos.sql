-- list_active_event_cards: добавить photos в фид активных карточек.
--
-- Зачем (замер 1149): 73% карточек в БАЗЕ имеют фото (5927 из 8130 в архиве,
-- там полные колонки), а в фиде активных (эта функция → data/events.json →
-- пререндер) поля photos НЕТ вовсе. Поэтому на витрине фото рендерилось только
-- у архивных страниц (их собирают из archive-lite-*.json, где photos есть), а
-- у активных страниц картинки не было ни у одной (20/20 без <img>).
-- Ложный вывод «источники фото не дают» снят: поле до базы не доезжает.
--
-- Этот файл САМОДОСТАТОЧЕН: он заменяет 20261129_list_active_event_cards_website.sql
-- (включает и website, и photos). Применять можно только его одного.
--
-- Возвращаемый набор меняется → DROP + CREATE в одном скрипте (у существующей
-- функции нельзя менять OUT-колонки через CREATE OR REPLACE).
-- ПРИМЕНЕНИЕ: Management API POST /v1/projects/{ref}/database/query с PAT `sbp_...`.
-- service-role DDL не может.
--
-- photos отдаём первым элементом массива (витрине и пререндеру нужна одна
-- обложка; полный набор остаётся в get_public_event) — это держит фид маленьким.

drop function if exists public.list_active_event_cards(int, int);

create or replace function public.list_active_event_cards(
  p_limit int default 1000,
  p_offset int default 0
)
returns table(
  id uuid,
  title text,
  title_ru text,
  title_en text,
  source_lang text,
  start_date date,
  end_date date,
  start_time time without time zone,
  end_time time without time zone,
  recurrence jsonb,
  city text,
  address text,
  description text,
  website text,
  photos text[],
  lat double precision,
  lng double precision,
  category_id text,
  price numeric,
  currency text,
  donation boolean,
  country text,
  language text,
  owner_id uuid
)
language sql
security definer
set search_path to 'public'
as $function$
  select
    e.id,
    e.title,
    e.title_ru,
    e.title_en,
    e.source_lang,
    e.start_date,
    e.end_date,
    e.start_time,
    e.end_time,
    e.recurrence,
    e.city,
    e.address,
    nullif(left(coalesce(e.description, ''), 700), '') as description,
    nullif(btrim(coalesce(e.website, '')), '') as website,
    case
      when e.photos is null then null
      when array_length(e.photos, 1) is null then null
      else e.photos[1:1]
    end as photos,
    e.lat,
    e.lng,
    e.category_id,
    e.price,
    e.currency,
    e.donation,
    e.country,
    e.language,
    e.owner_id
  from public.events e
  where e.status = 'active'
    and not exists (
      select 1 from public.profiles b
      where b.id = e.owner_id and b.blocked_at is not null
    )
    and (
      coalesce(e.end_date, e.start_date) >= current_date
      or (e.recurrence is not null and e.recurrence <> 'null'::jsonb and e.end_date is null)
    )
  order by e.start_date asc, e.id asc
  limit greatest(coalesce(p_limit, 1000), 1)
  offset greatest(coalesce(p_offset, 0), 0);
$function$;
