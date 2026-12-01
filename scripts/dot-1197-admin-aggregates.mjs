#!/usr/bin/env node
// ============================================================
// Гейт dot-1197: серверные агрегаты админки (admin_events_counts /
// admin_category_event_counts) против того, что реально читают вкладки.
//
// 0 запросов к базе: разбирает SQL-миграцию, src/lib/api.ts,
// src/lib/demo.ts, src/pages/admin/StatsTab.tsx, CategoriesTab.tsx.
//
// Зачем: замер 1194 показал, что listAllEvents() = 33.5 МБ raw на ОДНО
// открытие вкладки. Вкладки «Статистика» и «Категории» брали полный список
// ради 3 чисел и одного счётчика на категорию. Гейт ловит три класса поломки:
//   1) RPC отдаёт не те колонки, которые читает клиент (молчаливый null);
//   2) семантика счётчика разошлась с прежней клиентской
//      (end_date ?? start_date против coalesce(end_date,start_date));
//   3) вкладка снова зовёт listAllEvents (утечка трафика вернулась).
//
// Запуск: node scripts/dot-1197-admin-aggregates.mjs
//         node scripts/dot-1197-admin-aggregates.mjs --ctl   (контроль: портит
//         одно выражение select -> ровно 1 провал, exit 2)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const CTL = process.argv.includes('--ctl');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const sqlPath = 'supabase/migrations/20261201b_admin_aggregates.sql';
const sql = read(sqlPath);
const api = read('src/lib/api.ts');
const demo = read('src/lib/demo.ts');
const statsTab = read('src/pages/admin/StatsTab.tsx');
const catsTab = read('src/pages/admin/CategoriesTab.tsx');

let pass = 0;
const fails = [];
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`PASS ${name}`); }
  else { fails.push(name); console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`); }
};

/** Достать блок `returns table ( ... )` функции. */
function returnsColumns(src, fn) {
  const start = src.indexOf(`function public.${fn}(`);
  if (start < 0) return null;
  const retIdx = src.indexOf('returns table (', start);
  if (retIdx < 0) return null;
  const bodyStart = retIdx + 'returns table ('.length;
  const close = src.indexOf('\n)', bodyStart);
  if (close < 0) return null;
  return src
    .slice(bodyStart, close)
    .split('\n')
    .map((l) => l.replace(/--.*$/, '').trim())
    .filter(Boolean)
    .map((l) => l.split(/\s+/)[0].replace(/,$/, ''))
    .filter(Boolean);
}

// --- G1: колонки admin_events_counts совпадают с тем, что читает api.ts ---
const countsCols = returnsColumns(sql, 'admin_events_counts') ?? [];
const expectedCounts = ['total', 'active', 'past'];
check('G1 колонки admin_events_counts = total/active/past',
  JSON.stringify(countsCols) === JSON.stringify(expectedCounts),
  `получено [${countsCols.join(', ')}]`);

// --- G2: клиент читает ровно эти поля (r.total/r.active/r.past) ---
const apiCounts = api.slice(api.indexOf('async getEventsCounts'));
const apiCountsBody = apiCounts.slice(0, apiCounts.indexOf('\n  }\n'));
const readsAll = expectedCounts.every((c) => new RegExp(`r\\.${c}\\b`).test(apiCountsBody));
check('G2 api.getEventsCounts читает total/active/past из ответа RPC', readsAll);
check('G2b api.getEventsCounts передаёт p_today (локальная дата)', /p_today:\s*today/.test(apiCountsBody));

// --- G3: семантика счётчика совпадает с прежней клиентской ---
const sqlSemantics =
  /coalesce\(e\.end_date,\s*e\.start_date\)\s*>=\s*v_today/.test(sql) &&
  /coalesce\(e\.end_date,\s*e\.start_date\)\s*<\s*v_today/.test(sql);
check('G3 SQL: active = coalesce(end_date,start_date) >= v_today, past строго <', sqlSemantics);
const ctlPatched = CTL ? sql.replace(/>=\s*v_today/, '> v_today') : sql;
check('G3b контроль семантики (в режиме --ctl обязан падать)',
  /coalesce\(e\.end_date,\s*e\.start_date\)\s*>=\s*v_today/.test(ctlPatched),
  'выражение active испорчено');

// --- G4: v_today берётся из p_today, иначе current_date ---
check('G4 v_today = coalesce(p_today, current_date)',
  /v_today date := coalesce\(p_today,\s*current_date\)/.test(sql));

// --- G5: guard is_admin в ОБЕИХ функциях ---
const guards = (sql.match(/if not is_admin\(\) then/g) ?? []).length;
check('G5 is_admin guard в двух функциях', guards === 2, `найдено ${guards}`);

// --- G6: права — revoke public + grant authenticated для обеих ---
const revokes = (sql.match(/revoke all on function public\.admin_(events_counts\(date\)|category_event_counts\(\))/g) ?? []).length;
const grants = (sql.match(/grant execute on function public\.admin_(events_counts\(date\)|category_event_counts\(\))/g) ?? []).length;
check('G6 revoke/grant для обеих функций', revokes === 2 && grants === 2, `revoke ${revokes}, grant ${grants}`);

// --- G7: категории — группировка и фильтр null ---
check('G7 admin_category_event_counts: count(*) group by category_id, null отброшен',
  /group by e\.category_id/.test(sql) && /where e\.category_id is not null/.test(sql));
check('G7b колонки admin_category_event_counts = category_id/total',
  JSON.stringify(returnsColumns(sql, 'admin_category_event_counts') ?? []) === JSON.stringify(['category_id', 'total']));

// --- G8: вкладки больше НЕ читают полный список событий ---
check('G8 StatsTab не зовёт listAllEvents', !/listAllEvents\s*\(/.test(statsTab));
check('G8b CategoriesTab не зовёт listAllEvents', !/listAllEvents\s*\(/.test(catsTab));
check('G8c StatsTab берёт счётчики из api.getEventsCounts',
  /getEventsCounts\(todayIso\(\)\)/.test(statsTab));
check('G8d CategoriesTab берёт счётчики из api.getCategoryEventCounts',
  /getCategoryEventCounts\(\)/.test(catsTab));

// --- G9: фолбэк до миграции (PGRST202/42883) есть в обоих методах ---
const apiCats = api.slice(api.indexOf('async getCategoryEventCounts'));
const apiCatsBody = apiCats.slice(0, apiCats.indexOf('\n  }\n'));
check('G9 фолбэк на listAllEvents при отсутствии RPC (оба метода)',
  /PGRST202/.test(apiCountsBody) && /PGRST202/.test(apiCatsBody) &&
  /listAllEvents\(\)/.test(apiCountsBody) && /listAllEvents\(\)/.test(apiCatsBody));

// --- G10: демо-режим реализует тот же интерфейс ---
check('G10 DemoApi: getEventsCounts + getCategoryEventCounts',
  /async getEventsCounts\(/.test(demo) && /async getCategoryEventCounts\(/.test(demo));

// --- G11: аддитивность — list_all_events и старые функции не тронуты ---
// Сравнивать по КОДУ без комментариев: в шапке слово list_all_events упомянуто
// осознанно («не трогается»), и наивная проверка по всему файлу даёт ложный провал.
const sqlCode = sql
  .split('\n')
  .map((l) => l.replace(/--.*$/, ''))
  .join('\n');
check('G11 код миграции не трогает list_all_events / list_active_event_cards',
  !/list_all_events/.test(sqlCode) && !/list_active_event_cards/.test(sqlCode));

console.log(`\nИТОГ: ${pass}/${pass + fails.length} PASS`);
if (fails.length) {
  console.log('ПРОВАЛЫ: ' + fails.join('; '));
  process.exit(2);
}
console.log(CTL ? 'КОНТРОЛЬ: ожидался провал G3b — он и есть провал' : 'ПРОВАЛОВ 0');
