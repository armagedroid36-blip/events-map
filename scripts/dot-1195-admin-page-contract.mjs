// dot-1195: контракт миграции admin_events_page (серверная пагинация админки)
// против того, что РЕАЛЬНО рисует EventsTab.
// 0 запросов к базе: разбирает SQL-миграцию и TSX-таблицу.
// Находка: строка таблицы читает contact_* поля, которых в returns table НЕТ
// => после перевода вкладки на пагинацию контактная строка исчезнет молча.
//
// Запуск: node scripts/dot-1195-admin-page-contract.mjs [--ctl]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sqlPath = join(root, 'supabase/migrations/20261201a_admin_events_page.sql');
const tabPath = join(root, 'src/pages/admin/EventsTab.tsx');
const apiPath = join(root, 'src/lib/api.ts');

const CTL = process.argv.includes('--ctl');
const sql = readFileSync(sqlPath, 'utf8');
const tab = readFileSync(tabPath, 'utf8');
const api = readFileSync(apiPath, 'utf8');

// --- колонки returns table у admin_events_page ---
function pageColumns(src) {
  const i = src.indexOf('function public.admin_events_page');
  const m = /returns table \(([\s\S]*?)\n\)\s*language/.exec(src.slice(i));
  if (!m) return [];
  return m[1]
    .split('\n')
    .map((l) => l.replace(/--.*$/, '').trim())
    .filter((l) => l && !l.startsWith('--'))
    .join(' ')
    .split(',')
    .map((s) => s.trim().split(/\s+/)[0])
    .filter(Boolean);
}
let cols = pageColumns(sql);
if (CTL) cols = cols.filter((c) => c !== 'city'); // портим: убираем реально нужную колонку

// --- поля карточки, которые читает строка таблицы (pageItems.map .. </tbody>) ---
const a = tab.indexOf('pageItems.map');
const b = tab.indexOf('</tbody>', a);
const rowSrc = tab.slice(a, b);
const used = new Set();
for (const m of rowSrc.matchAll(/\bev\.([a-z_][a-z0-9_]*)/g)) used.add(m[1]);

const gates = [];
const gate = (name, ok, info) => gates.push({ name, ok, info });

// G1: каждая колонка, которую читает строка, есть в returns table
const missing = [...used].filter((f) => !cols.includes(f)).sort();
gate('G1 строка таблицы ⊆ returns table', missing.length === 0, missing.length ? `нет колонок: ${missing.join(', ')}` : 'все поля строки приходят');

// G2: счётчик общего числа в ответе (для серверной пагинации без второго запроса)
gate('G2 total_count в ответе', cols.includes('total_count'), cols.includes('total_count') ? 'count(*) over() есть' : 'нет total_count');

// G3: страница ограничена сверху (иначе «пагинация» отдаст всю таблицу)
const hasClamp = /least\(\s*coalesce\(p_limit/.test(sql) || /least\([^)]*p_limit/.test(sql);
gate('G3 p_limit ограничен сверху', hasClamp, hasClamp ? 'greatest/least вокруг p_limit' : 'p_limit без клампа');

// G4: поиск в SQL покрывает те же поля, что клиентский фильтр
const clientSearch = /`\$\{e\.title\} \$\{e\.city\}`/.test(tab);
const sqlSearchTitle = /e\.title ilike/.test(sql);
const sqlSearchCity = /e\.city[\s\S]{0,30}?ilike/.test(sql);
gate('G4 поиск = title+city', clientSearch && sqlSearchTitle && sqlSearchCity && missing.length === 0,
  `клиент title+city=${clientSearch}, SQL title=${sqlSearchTitle}, city=${sqlSearchCity}`);

// G5: доступ только админу
const definer = /security definer/.test(sql) && /if not is_admin\(\)/.test(sql);
gate('G5 security definer + is_admin', definer, definer ? 'проверка прав на входе' : 'нет проверки прав');

// G6: старая функция не тронута (аддитивность) — list_all_events не пересоздаётся
const touchesOld = /function public\.list_all_events/.test(sql);
gate('G6 list_all_events не тронут', !touchesOld, touchesOld ? 'миграция переписывает старую функцию' : 'аддитивно');

// G7: фронт ещё зовёт listAllEvents (значит правка фронта обязательна и она НЕ сделана)
const frontUsesOld = /rpc\('list_all_events'\)/.test(api);
gate('G7 фронт ещё на list_all_events', frontUsesOld, frontUsesOld ? 'api.listAllEvents -> list_all_events (пагинация не внедрена)' : 'фронт уже на пагинации');

// G8: редактор правки читает одну карточку (не всю таблицу)
gate('G8 admin_event_by_id для формы', /function public\.admin_event_by_id/.test(sql) && /returns setof events/.test(sql), 'форма правки берёт строку по id');

let fail = 0;
for (const g of gates) {
  if (!g.ok) fail++;
  console.log(`${g.ok ? 'PASS' : 'FAIL'}  ${g.name} — ${g.info}`);
}
console.log(`\nГЕЙТОВ: ${gates.length}, провалов: ${fail}`);
console.log(`полей строки таблицы: ${used.size} (${[...used].sort().join(', ')})`);
console.log(`колонок в admin_events_page: ${pageColumns(sql).length}`);
if (CTL) {
  const ctlOk = fail > 0 && gates.find((g) => g.name.startsWith('G1'))?.ok === false;
  console.log(`КОНТРОЛЬ: ${ctlOk ? 'PASS' : 'FAIL'} (--ctl обязан ломать G1)`);
  process.exit(ctlOk ? 0 : 3);
}
process.exit(fail === 0 ? 0 : 2);
