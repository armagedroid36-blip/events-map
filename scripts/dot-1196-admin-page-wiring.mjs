#!/usr/bin/env node
// Гейт 1196: фронт админки переведён на серверную пагинацию admin_events_page,
// но открытие формы правки идёт по ПОЛНОЙ карточке (admin_event_by_id).
//
// Зачем: страница таблицы несёт 24 колонки (без description/photos/address),
// и если открыть редактор строкой страницы, сохранение (payload = {...form})
// сотрёт эти поля у карточки. Гейт проверяет, что такого пути нет.
//
// 0 запросов к базе. CONTROL=1 — портит по одному признаку, гейт обязан упасть.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const ctl = process.env.CONTROL === '1';

let sql = read('supabase/migrations/20261201a_admin_events_page.sql');
let api = read('src/lib/api.ts');
let tab = read('src/pages/admin/EventsTab.tsx');

if (ctl) tab = tab.replace('offset: page * PAGE_SIZE', 'offset: 0');

let fails = 0;
const gates = [];
function gate(name, ok, detail) {
  gates.push({ name, ok, detail });
  if (!ok) fails++;
}

// 1. Сигнатура функции в SQL и имена параметров
const sig = sql.match(/create or replace function public\.admin_events_page\(([\s\S]*?)\)\s*returns table/);
const params = sig ? [...sig[1].matchAll(/\b(p_[a-z_]+)\s+[a-z]/g)].map((m) => m[1]) : [];
gate('G1 admin_events_page принимает 4 параметра', params.length === 4 && params.includes('p_limit') && params.includes('p_offset') && params.includes('p_status') && params.includes('p_search'), params.join(','));

// 2. API зовёт ровно эти параметры
for (const p of ['p_limit', 'p_offset', 'p_status', 'p_search']) {
  gate(`G2 api.ts передаёт ${p}`, api.includes(`${p}:`), '');
}

// 3. Фолбэк на отсутствие RPC (до применения миграции админка жива)
gate('G3 api.ts ловит отсутствие функции', /PGRST202/.test(api) && /42883/.test(api), '');
gate('G4 фолбэк режет listAllEvents в браузере', /listEventsPage[\s\S]{0,2200}?listAllEvents\(\)/.test(api), '');

// 5. total_count читается и вырезается из строки
gate('G5 total берётся из total_count', /total_count/.test(api) && /total_count/.test(sql), '');

// 6. Вкладка грузит страницу, а не всю таблицу
gate('G6 EventsTab больше не зовёт listAllEvents', !/api\.listAllEvents\(\)/.test(tab), '');
gate('G7 EventsTab зовёт listEventsPage', /listEventsPage\(\{/.test(tab), '');
gate('G8 offset считается от страницы', /offset:\s*page \* PAGE_SIZE/.test(tab), '');
gate('G9 limit = PAGE_SIZE', /limit:\s*PAGE_SIZE/.test(tab), '');

// 10. total приходит с сервера, а не из длины массива
gate('G10 вкладка держит total из ответа', /setTotal\(pd\.total\)/.test(tab) && /Math\.ceil\(total \/ PAGE_SIZE\)/.test(tab), '');

// 11. Поиск уходит на сервер
gate('G11 поиск передаётся в запрос', /listEventsPage\(\{[^}]*search:\s*query/.test(tab), '');

// 12. Правка — только по полной карточке
gate('G12 правка по id через getAdminEventById', /startEdit\(ev\.id!\)/.test(tab) && /getAdminEventById/.test(tab), '');
gate('G13 setEditing(ev) строкой страницы не остался', !/setEditing\(ev\)/.test(tab), '');
gate('G14 getAdminEventById зовёт admin_event_by_id', /admin_event_by_id/.test(api) && /admin_event_by_id/.test(sql), '');

// 15. Миграция аддитивная: старая функция не тронута
gate('G15 list_all_events в миграции не меняется', !/create or replace function public\.list_all_events/.test(sql), '');

// 16. Права: security definer + is_admin
gate('G16 security definer + is_admin', (sql.match(/security definer/g) || []).length >= 2 && (sql.match(/is_admin\(\)/g) || []).length >= 2, '');

console.log(`ГЕЙТ 1196: админка на серверной пагинации (фронт + миграция)`);
for (const g of gates) console.log(`${g.ok ? 'PASS' : 'FAIL'} ${g.name}${g.detail ? ' :: ' + g.detail : ''}`);
const failed = gates.filter((g) => !g.ok).length;
console.log(`ПРОВЕРЕНО ГЕЙТОВ: ${gates.length}, ПРОВАЛОВ: ${failed}`);
if (ctl) {
  const ctlOk = failed > 0;
  console.log(`КОНТРОЛЬ: ${ctlOk ? 'PASS (гейт упал на испорченном offset)' : 'FAIL (гейт не заметил порчи)'}`);
  process.exit(ctlOk ? 0 : 2);
}
process.exit(failed ? 1 : 0);
