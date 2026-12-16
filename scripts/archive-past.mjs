import { isQuotaError, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
// Архивация прошедших событий: active И записи в очереди модерации
// (needs_changes/rejected/moderation), у которых событие уже закончилось → archived.
// Условие: (end_date < сегодня) ИЛИ (end_date пусто И start_date < сегодня).
// Запускается в GitHub Actions после сборки, чтобы на карте не висели прошедшие,
// а в админке не копилась вечная очередь из мёртвых карточек (прошедшее событие
// нельзя ни опубликовать, ни исправить: с 04.10.2026 очередь чистится тем же шагом).
// DRY_RUN=1 — только показать список кандидатов, ничего не менять.
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;
const PAST_STATUSES = ['active', 'needs_changes', 'rejected', 'moderation'];

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const DRY_RUN = process.env.DRY_RUN === '1';
const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const today = new Date().toISOString().slice(0, 10);

/** Есть ли у события РЕАЛЬНОЕ правило повтора.
 *  jsonb 'null' (JSON-null), SQL NULL и пустой объект — не правило: такие
 *  события архивируются как разовые. См. миграцию 20260912_recurrence_jsonb_null.sql. */
function hasRecurrence(rec) {
  return Boolean(rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.freq === 'string' && rec.freq);
}

async function main() {
  // id → почему архивируем (для DRY_RUN-лога)
  const reasons = new Map();

  // 1) Есть end_date и он в прошлом — КРОМЕ регулярных: у ежедневных/недельных
  //    активностей end_date = дата самого занятия, поэтому ветка без проверки повтора
  //    архивировала ЖИВУЮ регулярку на следующий день после каждого показа (замер 18.11.2026:
  //    «Мафия (спортивная)» daily и «Колейбол» weekly лежали в архиве копией на каждую дату,
  //    живых близнецов 0 — класс «регулярка исчезает с карты»). Фронт сам считает
  //    ближайшую дату по recurrence, такие карточки архивировать нельзя.
  const { data: byEnd, error: e1 } = await db
    .from('events')
    .select('id, title, status, recurrence')
    .in('status', PAST_STATUSES)
    .lt('end_date', today);
  if (e1) {
    console.error('Ошибка выборки по end_date:', e1.message);
  }
  (byEnd || [])
    .filter((r) => !hasRecurrence(r.recurrence))
    .forEach((r) => reasons.set(r.id, `end_date < ${today} [${r.status}]`));

  // 2) end_date нет, start_date в прошлом (бессрочные регулярные НЕ архивируются).
  //    ПИТФОЛ: recurrence мог содержать jsonb 'null' (JSON-null, а не SQL NULL) —
  //    PostgREST-фильтр .is('recurrence', null) такие строки НЕ находит, и события
  //    с прошедшей датой копились активными (и висели в пре-рендере/sitemap).
  //    Поэтому читаем все строки без end_date, а правило повтора проверяем в JS.
  //    С 12.09.2026 писатели нормализуют JSON-null в SQL NULL (миграция
  //    20260912_recurrence_jsonb_null.sql, триггер events_recurrence_normalize),
  //    но проверка остаётся — на случай старых и внешних записей.
  const { data: byStart, error: e2 } = await db
    .from('events')
    .select('id, title, recurrence, status')
    .in('status', PAST_STATUSES)
    .is('end_date', null)
    .lt('start_date', today);
  if (e2) {
    console.error('Ошибка выборки по start_date:', e2.message);
  }
  (byStart || [])
    .filter((r) => !hasRecurrence(r.recurrence))
    .forEach((r) => reasons.set(r.id, `start_date < ${today}, без правила повтора [${r.status}]`));

  if (!reasons.size) {
    console.log('Прошедших активных событий нет.');
    return;
  }

  if (DRY_RUN) {
    console.log(`[dry] Прошедших активных событий: ${reasons.size}`);
    const titles = new Map([...(byEnd || []), ...(byStart || [])].map((r) => [r.id, r.title || '']));
    for (const [id, why] of reasons) {
      console.log(`[dry]   ${id.slice(0, 8)} | ${String(titles.get(id) || '').slice(0, 50)} | ${why}`);
    }
    return;
  }

  // Пачками по 100 id: после долгой квоты 402 прошедших накапливаются тысячи, а
  // один PATCH со всеми id даёт 400 Bad Request (URL длиннее лимита PostgREST).
  // 16.12.2026: прогон 49699795281 упал на этом шаге («Ошибка архивации: Bad Request»).
  const ids = [...reasons.keys()];
  let archived = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { error } = await db.from('events').update({ status: 'archived' }).in('id', chunk);
    if (error) {
      console.error('Ошибка архивации:', error.message);
      process.exit(1);
    }
    archived += chunk.length;
  }
  const byStatusArchived = {};
  for (const why of reasons.values()) {
    const st = (why.match(/\[([a-z_]+)\]/) || [, '?'])[1];
    byStatusArchived[st] = (byStatusArchived[st] || 0) + 1;
  }
  console.log(`Архивировано прошедших событий: ${reasons.size}.`, JSON.stringify(byStatusArchived));
}

main().catch((e) => {
  if (isQuotaError(e)) quotaSkip();
  console.error('Критическая ошибка:', e.message);
  process.exit(1);
});
