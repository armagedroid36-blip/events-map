// Гейт dot-1198: вкладка «Архив» читает базу СТРАНИЦАМИ, а не всей таблицей.
// 0 запросов к базе: разбирает src/pages/admin/ArchiveTab.tsx, src/lib/api.ts,
// src/lib/demo.ts и SQL миграции admin_events_page.
//
//   node scripts/dot-1198-archive-page-wiring.mjs          — проверка
//   CONTROL=1 node scripts/dot-1198-archive-page-wiring.mjs — самоконтроль
//     (портит status:'archived' и offset) — гейт обязан упасть ровно на G2/G4.
//
// Класс, который закрывается: listArchived() = select('*') по 8130 архивным
// строкам ≈ 57 МБ raw (~8.8 МБ gzip) на ОДНО открытие вкладки «Архив»,
// тогда как на экране 20 строк. Плюс строка страницы не несёт description,
// поэтому карточка в модалке должна тянуться целиком по id — иначе
// EventCard показывает обрезанное событие.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTROL = process.env.CONTROL === '1';

const rd = (p) => readFileSync(resolve(ROOT, p), 'utf8');
let tab = rd('src/pages/admin/ArchiveTab.tsx');
const api = rd('src/lib/api.ts');
const demo = rd('src/lib/demo.ts');
const sql = rd('supabase/migrations/20261201a_admin_events_page.sql');

if (CONTROL) {
  tab = tab.replace("status: 'archived'", "status: 'active'").replace("offset: page * PAGE_SIZE", 'offset: 0');
}

// Комментарии выкидываем: слово listArchived в шапке-объяснении не должно
// давать ложный провал (питфол: гейт ругался на собственный комментарий).
tab = tab.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const results = [];
const check = (id, ok, detail) => results.push({ id, ok, detail });

// G1 — вкладка больше не читает весь архив одним запросом
check('G1', !/listArchived\s*\(/.test(tab), 'ArchiveTab не зовёт listArchived()');

// G2 — страница запрашивается с фильтром статуса archived
check('G2', /listEventsPage\([\s\S]{0,200}?status:\s*'archived'/.test(tab), "listEventsPage({ ..., status: 'archived' })");

// G3 — размер страницы задан и не «вся таблица»
const ps = Number((tab.match(/const PAGE_SIZE\s*=\s*(\d+)/) || [])[1] ?? 0);
check('G3', ps > 0 && ps <= 50, `PAGE_SIZE = ${ps || 'нет'} (ожидание 1..50)`);

// G4 — смещение считается от номера страницы
check('G4', /offset:\s*page\s*\*\s*PAGE_SIZE/.test(tab), 'offset: page * PAGE_SIZE');

// G5 — total берётся из серверного ответа, а не из длины массива
check('G5', /setTotal\(r\.total\)/.test(tab) && /getAdminEventById/.test(tab), 'total с сервера + полная карточка по id');

// G6 — карточка в модалке открывается полной строкой (иначе правка/удаление по обрезанной)
check('G6', /await getApi\(\)\.getAdminEventById\(row\.id\)/.test(tab), 'openCard(): getAdminEventById(row.id)');

// G7 — API прокидывает статус в RPC и фильтрует фолбэк
check('G7', /p_status:\s*status/.test(api) && /all\.filter\(\(e\)\s*=>\s*e\.status\s*===\s*status\)/.test(api), 'p_status в RPC + фильтр фолбэка');

// G8 — RPC умеет статус и тот же порядок, что был у listArchived (start_date desc)
check(
  'G8',
  /p_status\s+text/.test(sql) && /p_status is null or e\.status = p_status/.test(sql) && /order by e\.start_date desc nulls last/.test(sql),
  'SQL: p_status + order start_date desc nulls last'
);

// G9 — демо-режим реализует тот же метод (иначе админка в демо падает)
check('G9', /listEventsPage/.test(demo) && /getAdminEventById/.test(demo), 'demo.ts: listEventsPage + getAdminEventById');

// G10 — вкладка не тянет список через supabase напрямую
check('G10', !/from\('events'\)/.test(tab), "нет прямого from('events') в вкладке");

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} — ${r.detail}`);
console.log(`\nИТОГ: ${results.length - failed.length}/${results.length} PASS`);
if (CONTROL) {
  const hit = failed.map((f) => f.id).join(',');
  const good = hit === 'G2,G4';
  console.log(`КОНТРОЛЬ: ${good ? 'PASS' : 'FAIL'} (упали ${hit || '—'}); ожидались G2,G4`);
  process.exit(good ? 0 : 2);
}
process.exit(failed.length ? 1 : 0);
