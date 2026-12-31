import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
// Разовая (идемпотентная) дедупликация карточек событий.
//
// Дубли появились из-за дефекта existingKeys(): PostgREST отдаёт максимум 1000
// строк, поэтому ключи части событий не загружались и сборщики вставляли те же
// события повторно (у каждой копии свой URL /event/<uuid>/, одинаковые
// title/h1/description и self-canonical — прямой вред для SEO).
//
// Что делает: среди статусов active/moderation/needs_changes находит группы
// карточек одного и того же события и оставляет в группе ОДНУ запись —
// с минимальным created_at (первую, которую уже могли проиндексировать),
// при равенстве — более заполненную. Остальные переводятся в status='archived';
// физически ничего не удаляется.
//
// Признаки одного и того же события (объединяем, если совпал любой):
//  1) title + start_date + city;
//  2) title + start_date + место (координаты ближе 1 км) — ловит расхождение
//     города у одного и того же места («Чемаги, Bali» vs «Табанан, Bali»);
//  3) title + city + start_time + пересечение дат — ловит связку «серия
//     (recurrence) + одиночный анонс того же занятия»;
// где title сравнивается и по RU, и по EN варианту (EN-перевод машинный, у
// разных копий одного события он совпадает).
//
// Запуск:
//   DRY_RUN=1 node scripts/dedupe-events.mjs   — только отчёт, без записи
//   node scripts/dedupe-events.mjs             — заархивировать дубли
//
// Переменные окружения: SUPABASE_URL (или VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE.
import { createClient } from '@supabase/supabase-js';
import { selectAll, countRows } from './db-rows.mjs';
import * as liveDupe from './live-dupe-key.mjs';
import { cnWindowDupeOf } from './cn-interval-dupe.mjs';
import { cnSameDateDupeOf } from './cn-samedate-dupe.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const DRY_RUN = process.env.DRY_RUN === '1';
const STATUSES = ['active', 'moderation', 'needs_changes'];
const CHUNK = 50;        // сколько id отправляем в одном update (длина URL у PostgREST ограничена)
const NEAR_M = 1000;     // «то же место» — координаты ближе 1 км
const HORIZON_DAYS = 120; // на сколько вперёд разворачиваем расписание регулярных событий

const COLUMNS = [
  'id', 'title', 'title_ru', 'title_en', 'city', 'website', 'status', 'created_at',
  'start_date', 'start_time', 'end_time', 'end_date', 'recurrence', 'address', 'lat', 'lng',
  'photos', 'price', 'currency', 'contact', 'category_id', 'source_type', 'description_en',
].join(',');

const norm = (v) => String(v ?? '').trim().toLowerCase();

/** Все варианты названия карточки (RU и EN): у копий одного события совпадает хоть один */
function titleAliases(e) {
  const out = new Set();
  for (const t of [e.title_ru, e.title, e.title_en]) {
    const n = norm(t);
    if (n) out.add(n);
  }
  return [...out];
}

function hasCoords(e) {
  return typeof e.lat === 'number' && typeof e.lng === 'number';
}

/** Расстояние между координатами в метрах */
function distanceM(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Даты вхождений карточки: одиночная — своя дата; регулярная — до end_date или горизонта */
function occurrences(e) {
  const out = [];
  if (!e.start_date) return out;
  out.push(e.start_date);
  const rec = e.recurrence;
  if (!rec || !rec.freq || !rec.days?.length && rec.freq !== 'daily') return out;

  const horizon = new Date(Date.now() + HORIZON_DAYS * 86400000);
  const stop = e.end_date ? new Date(`${e.end_date}T00:00:00Z`) : horizon;
  const limit = stop < horizon ? stop : horizon;
  const cursor = new Date(`${e.start_date}T00:00:00Z`);
  const days = rec.days || [];
  const iso = (d) => d.toISOString().slice(0, 10);
  for (let i = 0; i < 400 && cursor <= limit; i++) {
    const dow = cursor.getUTCDay() || 7; // 1=Пн..7=Вс
    const hits = rec.freq === 'daily' || (rec.freq === 'weekly' && (!days.length || days.includes(dow)));
    if (hits && iso(cursor) !== e.start_date) out.push(iso(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/** Заполненность карточки — чем больше значимых полей, тем ценнее запись */
const FILLED_FIELDS = [
  'start_time', 'end_date', 'address', 'lat', 'lng', 'photos', 'price', 'contact',
  'title_en', 'description_en', 'source_type', 'recurrence',
];

function filledScore(e) {
  let n = 0;
  for (const f of FILLED_FIELDS) {
    const v = e[f];
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue;
    n++;
  }
  return n;
}

/** Какая запись остаётся: сначала — видимая публике (active > moderation > needs_changes >
 *  rejected > archived), затем минимальный created_at, при равенстве — более заполненная, затем id.
 *
 *  Питфол (03.10.2026, «Tiên Sa Show» Дананг): правило «перекрытие расписания» свело
 *  новую карточку [moderation] 2026-10-04 (ежедневное шоу) со старой [needs_changes] 2026-09-22.
 *  Прежний порядок (только created_at + заполненность) оставлял СТАРУЮ — скрытую от публики,
 *  а ЖИВУЮ отправлял в архив → событие исчезало с карты (публично видна только active).
 *  Статус — приоритетнее и возраста, и заполненности: незачем беречь карточку, которой
 *  публика не видит. Поля проигравших не теряются — их переносит enrich(). */
const STATUS_KEEPER_RANK = { active: 0, moderation: 1, needs_changes: 2, rejected: 3, archived: 4 };

function pickKeeper(rows, preferIds) {
  return [...rows].sort((a, b) => {
    const ra = STATUS_KEEPER_RANK[a.status] ?? 9;
    const rb = STATUS_KEEPER_RANK[b.status] ?? 9;
    if (ra !== rb) return ra - rb;
    // Канон пары «bz↔CN один день» (блок 6): оставляем bz-карточку (она с площадкой).
    if (preferIds && preferIds.size) {
      const pa = preferIds.has(a.id) ? 0 : 1;
      const pb = preferIds.has(b.id) ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    // Канон пары «bz-интервал ↔ CN-окно» — интервальная bz-карточка: она одна
    // несёт всё событие целиком (1917/1919: каноном оставляли именно её).
    const ia = /cyprus\.bz/.test(String(a.website || '')) && a.end_date ? 0 : 1;
    const ib = /cyprus\.bz/.test(String(b.website || '')) && b.end_date ? 0 : 1;
    if (ia !== ib) return ia - ib;
    const ca = a.created_at || '';
    const cb = b.created_at || '';
    if (ca !== cb) return ca < cb ? -1 : 1;
    const sa = filledScore(a);
    const sb = filledScore(b);
    if (sa !== sb) return sb - sa;
    return String(a.id) < String(b.id) ? -1 : 1;
  })[0];
}

// ===== Объединение карточек в группы (union-find) =====

function makeUnionFind(rows) {
  const parent = new Map(rows.map((r) => [r.id, r.id]));
  const rules = new Map(); // id → Set правил, по которым карточка вошла в группу
  const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
  const union = (a, b, rule) => {
    const ra = find(a.id);
    const rb = find(b.id);
    if (ra === rb) return false;
    parent.set(rb, ra);
    for (const id of [a.id, b.id]) {
      if (!rules.has(id)) rules.set(id, new Set());
      rules.get(id).add(rule);
    }
    return true;
  };
  return { find, union, rules };
}

function buildGroups(rows) {
  const { find, union, rules } = makeUnionFind(rows);

  // 1) title + дата + город
  const byTitleDateCity = new Map();
  // 2) title + дата (склейка по месту)
  const byTitleDate = new Map();
  // 3) title + город + время (склейка по перекрытию расписаний)
  const byTitleCityTime = new Map();
  const push = (map, key, row) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };

  for (const e of rows) {
    for (const alias of titleAliases(e)) {
      push(byTitleDateCity, `${alias}|${e.start_date || ''}|${norm(e.city)}`, e);
      push(byTitleDate, `${alias}|${e.start_date || ''}`, e);
      push(byTitleCityTime, `${alias}|${norm(e.city)}|${e.start_time || ''}`, e);
    }
  }

  for (const list of byTitleDateCity.values()) {
    for (let i = 1; i < list.length; i++) union(list[0], list[i], 'title+дата+город');
  }

  const coordsEdges = [];
  for (const list of byTitleDate.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (!hasCoords(a) || !hasCoords(b)) continue;
        const d = distanceM(a, b);
        if (d <= NEAR_M && union(a, b, 'title+дата+то же место')) {
          coordsEdges.push({ a, b, d: Math.round(d) });
        }
      }
    }
  }

  const seriesEdges = [];
  for (const list of byTitleCityTime.values()) {
    if (list.length < 2) continue;
    const dates = list.map((e) => new Set(occurrences(e)));
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (find(list[i].id) === find(list[j].id)) continue;
        const overlap = [...dates[i]].filter((d) => dates[j].has(d));
        if (!overlap.length) continue;
        if (union(list[i], list[j], 'перекрытие расписания')) {
          seriesEdges.push({ a: list[i], b: list[j], overlap: overlap.slice(0, 3) });
        }
      }
    }
  }

  // 4) живой дубль одного события под разными URL/переводом у источника:
  //    тот же день + тот же город + >=3 общих значимых слова по любой паре
  //    псевдонимов названия + «то же место» (scripts/live-dupe-key.mjs).
  //    4б) тот же класс, но с аббревиатурой в названии («S.V.E.T.» / «С.В.Е.Т.»):
  //    обычный ключ слеп, т.к. токены аббревиатуры длиной 1 отбрасываются —
  //    liveAbbrevMatch схлопывает точки и требует ту же проверку места.
  const liveEdges = [];
  const byDayCity = new Map();
  for (const e of rows) push(byDayCity, liveDupe.dayKey(e), e);
  for (const list of byDayCity.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        // Абонемент на весь день/фестиваль («General Admission Ticket», «единый билет») —
        // отдельная карточка: с программами того же дня его не склеиваем (кейс 1038).
        if (liveDupe.isUmbrellaTicket(list[i]) !== liveDupe.isUmbrellaTicket(list[j])) continue;
        const reason = liveDupe.liveDupeMatch(list[i], list[j])
          || liveDupe.liveAbbrevMatch(list[i], list[j])
          || liveDupe.liveLangPlaceMatch(list[i], list[j])
          // кросс-источниковые дубли (греческий ↔ RU/EN агрегатор): разные
          // алфавиты названий/адресов, транслитерация в live-dupe-key
          || liveDupe.liveCrossSourceMatch(list[i], list[j]);
        if (reason && union(list[i], list[j], reason)) liveEdges.push({ a: list[i], b: list[j], rule: reason });
      }
    }
  }

  // 5) CN-окно внутри живой bz-карточки-интервала (замер 1917, 31.12.2026):
  //    агрегатор Cyprus Now режет длинное событие (ярмарка/фестиваль/выставка)
  //    на окна по 2-5 дней, а Cyprus.BZ держит его одним интервалом. Названия
  //    на разных языках, даты и адреса разные — ключи слепы. Правило требует
  //    ТРИ признака (окно внутри интервала >=2 дн + пин <=100 м + общее
  //    содержательное слово названия): один радиус без темы даёт ложные
  //    (у музея Византии в 195 м — чужие выставки).
  const intervalEdges = [];
  const bzIntervals = rows.filter((r) => /cyprus\.bz/.test(String(r.website || '')) && r.end_date && r.start_date);
  const cnRows = rows.filter((r) => /cyprusnow\.app/.test(String(r.website || '')));
  for (const bz of bzIntervals) {
    for (const cn of cnRows) {
      if (find(bz.id) === find(cn.id)) continue;
      const res = cnWindowDupeOf(bz, cn);
      if (res.dupe && union(bz, cn, 'CN-окно в bz-интервале')) {
        intervalEdges.push({ a: bz, b: cn, common: res.common, m: res.m });
      }
    }
  }

  // 6) кросс-источниковый дубль bz↔CN на ОДНОМ дне (замер 1921/1922, эталон 1919):
  //    у одной адрес-заглушка «Город, Кипр», названия слегка разные, билетной
  //    ссылки в базе нет — правило cnSameDateDupeOf (одна дата+город+время,
  //    заглушка адреса хотя бы у одной, >=1 общее редкое слово названия).
  const sameDayEdges = [];
  const bzAll = rows.filter((r) => /cyprus\.bz/.test(String(r.website || '')));
  for (const bz of bzAll) {
    for (const cn of cnRows) {
      if (find(bz.id) === find(cn.id)) continue;
      const res = cnSameDateDupeOf(bz, cn);
      if (res.dupe && union(bz, cn, 'bz↔CN один день')) {
        sameDayEdges.push({ a: bz, b: cn, common: res.common });
      }
    }
  }

  const groups = new Map();
  for (const e of rows) {
    const root = find(e.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(e);
  }
  return { groups: [...groups.values()].filter((g) => g.length > 1), rules, coordsEdges, seriesEdges, liveEdges, intervalEdges, sameDayEdges };
}

async function archive(ids) {
  let archived = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    if (DRY_RUN) {
      archived += part.length;
      continue;
    }
    const { error } = await db.from('events').update({ status: 'archived' }).in('id', part);
    if (error) {
      console.error(`  Ошибка архивации (${part.length} шт.): ${error.message}`);
      continue;
    }
    archived += part.length;
  }
  return archived;
}

/** Удалить архивные КОПИИ одного события.
 *
 * Зачем: архивация (archive()) не удаляет дубль, а переводит его в status
 * 'archived' — страницы архивных событий публикуются с 21.09.2026, поэтому
 * каждая копия остаётся в индексе со своим URL и одинаковым title (25.09.2026:
 * в базе накопилось 1492 архивных копии и 10 групп одинаковых title на разных
 * id). Здесь копии убираются физически — по строгому ключу (название + дата +
 * город + время + адрес) и ТОЛЬКО со статусом 'archived': живые карточки
 * (active/moderation/needs_changes/rejected) не удаляются никогда.
 * Бэкап перед прогоном: ежедневный дамп Supabase; лог удаляемых id — в выводе.
 * Отключить: PRUNE_ARCHIVED=0.
 */
async function pruneArchivedCopies() {
  if (process.env.PRUNE_ARCHIVED === '0') {
    console.log('Удаление архивных копий отключено (PRUNE_ARCHIVED=0).');
    return;
  }
  // Сначала — живые близнецы (два источника об одном событии: названия
  // различаются хвостом, но совпадают дата, время и адрес и первые слова
  // названия). Их не удаляем, а архивируем — обратимо и совпадает с
  // поведением основного прохода dedupe. Пример: «10th Rural Culture Festival
  // - Paralimni, Municipality of Par…» и «… by KOAP in Protaras» — один
  // фестиваль 2 октября на Lefkolla Municipal Square.
  const liveRows = await selectAll(db, 'events',
    'id, title, title_ru, start_date, start_time, address, status, created_at',
    { filter: (q) => q.in('status', STATUSES) });
  // Питфол (19.11.2026, прогон 44568813589): первые 3 слова названия БЕЗ фильтра
  // значимости склеивали разные мастерские одной студии — «Творческая мастерская
  // Pangolin: Magic Paper Canvas…» ↔ «…: Bracelet Making…» (одна дата/время/адрес,
  // первые 3 слова одинаковые) — карточка уходила в архив вопреки правке 996,
  // которая чистила тот же класс в live-dupe-key. Берём слова через words()
  // (там STOP/FUNC: творческая/мастерская/workshop/pangolin…) и требуем ДВА
  // значимых слова: у разных мастерских они различаются (magic/paper ↔ bracelet).
  // 23.11.2026 (запуск 1036→1037): ДВА слова мало, когда у площадки/фестиваля общий бренд
  // в начале названия: «BEYOND DISDANCE — IN-BETWEEN» ↔ «… — We Centric» (Synergeio,
  // Лимасол, 04.12 21:00) склеивались по «beyond disdance» + дата/время/адрес, и 7 РАЗНЫХ
  // спектаклей фестиваля уходили в архив (снималось дважды, в 15:12Z и 16:40Z прогонах).
  // Третье значимое слово различает программы (between/centric/everest/sprt).
  const prefixKey = (e) => {
    const words = liveDupe.words(e.title_ru || e.title).slice(0, 3).join(' ');
    const addr = norm(e.address);
    if (!words || words.split(' ').length < 2 || !addr || !e.start_time) return null;
    return [e.start_date, e.start_time, addr, words].join('|');
  };
  const liveGroups = new Map();
  for (const e of liveRows) {
    const k = prefixKey(e);
    if (!k) continue;
    if (!liveGroups.has(k)) liveGroups.set(k, []);
    liveGroups.get(k).push(e);
  }
  const toArchive = [];
  for (const g of liveGroups.values()) {
    if (g.length < 2) continue;
    const sorted = [...g].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    for (const e of sorted.slice(1)) toArchive.push(e.id);
  }
  if (toArchive.length) {
    console.log('');
    console.log(`Живые близнецы (совпали дата, время, адрес и начало названия): ${toArchive.length}`);
    for (const id of toArchive) console.log(`  архивируем: ${id}`);
    if (!DRY_RUN) {
      const n = await archive(toArchive);
      console.log(`Заархивировано близнецов: ${n}`);
    }
  }

  const rows = await selectAll(db, 'events',
    'id, title, title_ru, start_date, start_time, city, address, status, created_at',
    { log: (m) => console.log(`  ${m}`) });
  const rank = { active: 0, moderation: 1, needs_changes: 2, rejected: 3, archived: 4 };
  const strictKey = (e) => [
    norm(e.title_ru || e.title).replace(/[^\p{L}\p{N}]+/gu, ''),
    e.start_date,
    norm(e.city),
    e.start_time || '',
    norm(e.address),
  ].join('|');
  const groups = new Map();
  for (const e of rows) {
    const k = strictKey(e);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const toDelete = new Set();
  const pickLosers = (list) => {
    const sorted = [...list].sort((a, b) => {
      const s = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      if (s !== 0) return s;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
    for (const e of sorted.slice(1)) {
      if (e.status === 'archived') toDelete.add(e.id);
    }
  };
  for (const g of groups.values()) {
    if (g.length >= 2) pickLosers(g);
  }
  // Второй проход (по адресу+дате+времени) НЕ применяем: проверка на dry-run
  // 25.09.2026 показала, что под него попадают РАЗНЫЕ события одной программы в
  // одном месте и время («Искусство и Бали 2026» и «Международная ярмарка…» в
  // Nuanu Creative City; две разные программы кинофестиваля Minikino) — 24 из 26
  // находок ложные. Совпадать должны название И место, иначе удаление вредит.
  if (!toDelete.size) {
    console.log('Архивные копии: не найдено.');
    return;
  }
  const deleteIds = [...toDelete];
  console.log(`Архивные копии одного события: ${deleteIds.length}`);
  for (let i = 0; i < deleteIds.length; i += CHUNK) {
    const part = deleteIds.slice(i, i + CHUNK);
    if (DRY_RUN) {
      console.log(`  [DRY] удалить: ${part.join(', ')}`);
      continue;
    }
    const { error } = await db.from('events').delete().in('id', part);
    if (error) {
      console.error(`  Ошибка удаления (${part.length} шт.): ${error.message}`);
      continue;
    }
    console.log(`  удалено: ${part.length}`);
  }
  console.log(`${DRY_RUN ? 'Будет удалено' : 'Удалено'} архивных копий: ${deleteIds.length}`);
}

/** Поля, которые переносим из дубля в оставленную карточку, если у неё они пустые */
const ENRICH_FIELDS = [
  'start_time', 'end_time', 'address', 'photos', 'price', 'currency', 'contact',
  'title_en', 'description_en', 'description', 'category_id',
];

const isBlank = (v) =>
  v === null || v === undefined || v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);

/**
 * Подтянуть в оставленную карточку данные из архивных копий (только в пустые поля).
 * Без этого дедуп мог бы «уронить» цену/фото, которые были только у копии.
 */
async function enrich(keeper, rest) {
  const patch = {};
  // Питфол (03.10.2026, «Tiên Sa Show»): в старой карточке адресом оказалось само НАЗВАНИЕ
  // события («Tiên Sa Show»), и enrich тащил этот мусор в живую карточку. Адрес, совпадающий
  // с названием события (в любой раскладке), не переносим.
  const titleKeys = new Set(
    [keeper, ...rest].flatMap((e) => [e.title, e.title_ru, e.title_en]).filter(Boolean).map((t) => norm(t)),
  );
  for (const f of ENRICH_FIELDS) {
    if (!isBlank(keeper[f])) continue;
    for (const dup of rest) {
      if (dup[f] === undefined || isBlank(dup[f])) continue;
      if (f === 'address' && titleKeys.has(norm(dup[f]))) continue;
      patch[f] = dup[f];
      break;
    }
  }
  // Координаты переносим парой
  if (isBlank(keeper.lat) && isBlank(keeper.lng)) {
    const withCoords = rest.find((d) => !isBlank(d.lat) && !isBlank(d.lng));
    if (withCoords) {
      patch.lat = withCoords.lat;
      patch.lng = withCoords.lng;
    }
  }
  if (!Object.keys(patch).length) return null;
  if (DRY_RUN) return patch;
  const { error } = await db.from('events').update(patch).eq('id', keeper.id);
  if (error) {
    console.error(`  Ошибка дозаполнения оставленной карточки ${keeper.id.slice(0, 8)}: ${error.message}`);
    return null;
  }
  return patch;
}

function short(e) {
  return `${e.id.slice(0, 8)} [${e.status}] ${e.start_date} ${e.start_time || '--:--'} «${String(e.title).slice(0, 45)}» ${e.city || '—'}`;
}

async function main() {
  const total = await countRows(db, 'events');
  const rows = await selectAll(db, 'events', COLUMNS, {
    filter: (q) => q.in('status', STATUSES),
    log: (m) => console.log(`  ${m}`),
  });
  const byStatus = {};
  for (const e of rows) byStatus[e.status] = (byStatus[e.status] || 0) + 1;
  console.log(`Строк в events: ${total}. Карточек в статусах ${STATUSES.join('/')}: ${rows.length}${DRY_RUN ? ' (DRY_RUN: только отчёт)' : ''}`);
  console.log(`Статусы: ${STATUSES.map((s) => `${s}=${byStatus[s] || 0}`).join(', ')}`);

  const { groups, rules, coordsEdges, seriesEdges, liveEdges, intervalEdges, sameDayEdges } = buildGroups(rows);
  // Канон пары «bz↔CN один день» (блок 6) — карточка Cyprus.BZ: она несёт
  // название площадки и адрес, а у CN адрес-заглушка «Город, Кипр» (эталон 1919).
  const preferBz = new Set(sameDayEdges.map((e) => e.a.id));

  const idsToArchive = [];
  const extraGroups = [];
  const enriched = [];
  const deadGroups = [];
  let archivedFrom = {};
  // Страховка «у события не остаётся живой карточки» (запуск 1023): группу, где НЕТ
  // ни одной карточки, видимой публике (active/moderation), дедуп не трогает.
  // Кейс-эталон: «Рождественская деревня в марине Ая-Напа» (28.11–06.01), запуск 1021 —
  // обе копии пары лежали в archived, и шаг дедупа, дожимая группу, лишь перекладывал
  // архивное в архивное: событие на карту не возвращалось. Такие группы печатаем —
  // решение (восстановить канон) принимает свип/человек, а не дедуп.
  const LIVE_STATUSES = new Set(['active', 'moderation']);
  for (const g of groups) {
    const keeper = pickKeeper(g, preferBz);
    if (!g.some((e) => LIVE_STATUSES.has(e.status))) {
      deadGroups.push({ g, keeper });
      continue;
    }
    const rest = g.filter((e) => e.id !== keeper.id);
    const patch = await enrich(keeper, rest);
    if (patch) enriched.push({ id: keeper.id, title: keeper.title, fields: Object.keys(patch) });
    idsToArchive.push(...rest.map((e) => e.id));
    for (const e of rest) archivedFrom[e.status] = (archivedFrom[e.status] || 0) + 1;
    const usedRules = new Set();
    for (const e of g) for (const r of rules.get(e.id) || []) usedRules.add(r);
    if ([...usedRules].some((r) => r !== 'title+дата+город')) {
      extraGroups.push({ g, keeper, rest, usedRules: [...usedRules] });
    }
  }

  console.log('');
  console.log(`Групп дублей: ${groups.length} (записей в них ${groups.reduce((n, g) => n + g.length, 0)})`);
  console.log(`  из них склеено по месту (координаты): ${coordsEdges.length} связок`);
  console.log(`  из них склеено по перекрытию расписания: ${seriesEdges.length} связок`);
  console.log(`  из них склеено как живой дубль (разные URL/перевод): ${liveEdges.length} связок`);
  console.log(`  из них склеено как CN-окно внутри bz-интервала: ${intervalEdges.length} связок`);
  console.log(`  из них склеено как bz↔CN один день (общее слово названия): ${sameDayEdges.length} связок`);
  for (const e of coordsEdges) console.log(`    место ~${e.d} м: ${short(e.a)} ↔ ${short(e.b)}`);
  for (const e of seriesEdges) console.log(`    расписание ${e.overlap.join(',')}: ${short(e.a)} ↔ ${short(e.b)}`);
  for (const e of liveEdges) console.log(`    живой дубль (${e.rule}): ${short(e.a)} ↔ ${short(e.b)}`);
  for (const e of intervalEdges) console.log(`    CN-окно в bz-интервале (${e.m} м, ${e.common.join(',')}): ${short(e.a)} ↔ ${short(e.b)}`);
  for (const e of sameDayEdges) console.log(`    bz↔CN один день (${e.common.join(',')}): ${short(e.a)} ↔ ${short(e.b)}`);
  console.log(`  Групп БЕЗ живой карточки (не трогаем, нужен свип/восстановление): ${deadGroups.length}`);
  for (const d of deadGroups) for (const e of d.g) console.log(`    мёртвая группа: ${short(e)}`);

  const archived = await archive(idsToArchive);
  console.log('');
  console.log(`${DRY_RUN ? 'Будет заархивировано' : 'Заархивировано'} записей: ${archived} (${Object.entries(archivedFrom).map(([s, n]) => `${s}=${n}`).join(', ') || '—'})`);
  if (enriched.length) {
    console.log(`${DRY_RUN ? 'Будет дозаполнено' : 'Дозаполнено'} оставленных карточек: ${enriched.length}`);
    for (const e of enriched) console.log(`    ${e.id.slice(0, 8)} «${String(e.title).slice(0, 40)}» ← ${e.fields.join(', ')}`);
  }

  const examples = groups.slice().sort((a, b) => b.length - a.length).slice(0, 5);
  if (examples.length) {
    console.log('');
    console.log('Примеры групп:');
    for (const g of examples) {
      const keeper = pickKeeper(g, preferBz);
      console.log(`  «${String(keeper.title).slice(0, 50)}» ${keeper.start_date} ${keeper.city || '—'}`);
      for (const r of g) {
        console.log(`    ${r.id === keeper.id ? 'ОСТАВЛЕН ' : 'архив    '} ${short(r)} создано ${r.created_at} заполнено=${filledScore(r)}`);
      }
    }
  }

  if (extraGroups.length) {
    console.log('');
    console.log('Группы, найденные не по «title+дата+город» (проверить глазами):');
    for (const { g, keeper, rest } of extraGroups) {
      console.log(`  «${String(keeper.title).slice(0, 50)}» ${keeper.start_date}:`);
      for (const r of g) console.log(`    ${r.id === keeper.id ? 'ОСТАВЛЕН ' : 'архив    '} ${short(r)} website=${r.website || '—'}`);
      if (rest.length) console.log(`    (будет архивировано ${rest.length})`);
    }
  }

  if (!DRY_RUN) {
    // ВАЖНО: читаем ТЕМ ЖЕ набором колонок, что и основной проход (COLUMNS).
    // Питфол 05.10.2026: контрольное чтение брало список без address — а
    // live-dupe-key.isCityLevelAddr() считает отсутствующий адрес «адресом
    // уровня города», из-за чего правило «живой дубль» вырождалось и контроль
    // печатал «групп дублей осталось — 11» на карточках, где дублей нет
    // (проверка: scripts/dedupe-leftover-probe.mjs — 14 пар без address, 0 с ним).
    const after = await selectAll(db, 'events', COLUMNS, {
      filter: (q) => q.in('status', STATUSES),
    });
    const { groups: leftGroups } = buildGroups(after);
    const byStatusAfter = {};
    for (const e of after) byStatusAfter[e.status] = (byStatusAfter[e.status] || 0) + 1;
    console.log('');
    console.log(`Контроль: карточек в ${STATUSES.join('/')} — ${after.length} (${STATUSES.map((s) => `${s}=${byStatusAfter[s] || 0}`).join(', ')})`);
    console.log(`Контроль: групп дублей осталось — ${leftGroups.length}`);
  }

  // После склейки живых карточек — убрать архивные КОПИИ (иначе каждая копия
  // остаётся публичной страницей с тем же title и копит сирот в индексе).
  console.log('');
  await pruneArchivedCopies();
}

main().catch((e) => {
  if (isQuotaError(e)) quotaSkip();
  console.error('Ошибка дедупликации:', e.message);
  process.exit(1);
});
