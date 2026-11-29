// Контракт поля `website` от базы до статической страницы события (1142–1143).
//
// Зачем: ремонт 1143 (миграция RPC +website, анкер «Источник / Билеты») ломается
// молча, если где-то в цепочке имена полей расходятся:
//   миграция RPC (website) → build-events-snapshot (строки как есть) →
//   data/events.json (cards[].website) → seo-prerender (ev.website → анкер) и
//   src/lib/api.ts (SPA: кнопка билетов).
// Проверка ничего не пишет и не ходит в сеть: читает файлы репозитория и
// импортирует настоящую функцию анкера.
//
// Запуск: node scripts/dot-1144-field-contract-check.mjs

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceLinkHtml, sanitizeWebsite } from './source-link.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const MIG_NEW = 'supabase/migrations/20261129_list_active_event_cards_website.sql';
const MIG_PREV = 'supabase/migrations/20261109_list_active_event_cards_description.sql';

let failed = 0;
const ok = (name, extra = '') => console.log(`ok   ${name}${extra ? ' — ' + extra : ''}`);
const bad = (name, extra = '') => {
  failed++;
  console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`);
};

/** OUT-колонки функции из `returns table( ... )`: имена в порядке объявления. */
function outColumns(sql) {
  const start = sql.indexOf('returns table(');
  if (start < 0) return [];
  const body = sql.slice(start + 'returns table('.length);
  const cols = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')' && depth === 0) break;
    if (ch === ')' && depth > 0) depth--;
    if (depth === 0 && ch === ',') {
      const name = cur.trim().split(/\s+/)[0];
      if (name) cols.push(name);
      cur = '';
      continue;
    }
    cur += ch;
  }
  return cols;
}

// 1. Миграция добавляет ровно одну колонку и не теряет остальные.
const colsPrev = outColumns(read(MIG_PREV));
const colsNew = outColumns(read(MIG_NEW));
const added = colsNew.filter((c) => !colsPrev.includes(c));
const lost = colsPrev.filter((c) => !colsNew.includes(c));
added.length === 1 && added[0] === 'website'
  ? ok('миграция добавляет website', `${colsNew.length} колонок (было ${colsPrev.length})`)
  : bad('миграция добавляет website', `добавлено [${added}], потеряно [${lost}]`);
lost.length === 0 ? ok('ни одна колонка не потеряна') : bad('потеряны колонки', lost.join(','));

// 2. select-часть отдаёт в website именно e.website (не пустую заглушку).
/nullif\(btrim\(coalesce\(e\.website,\s*''\)\),\s*''\) as website/.test(read(MIG_NEW))
  ? ok('select: e.website с пустым → null')
  : bad('select не отдаёт e.website в колонку website');

// 3. DROP+CREATE не должен тянуть за собой потерю прав: сверяем с предыдущей
// определением — у прод-версии (1109) тоже нет revoke/grant, значит поведение
// прав не меняется. Появившийся «голый» drop без грантов у ОБОИХ файлов — норма.
const grantsNew = (read(MIG_NEW).match(/\b(grant|revoke)\b/g) || []).length;
const grantsPrev = (read(MIG_PREV).match(/\b(grant|revoke)\b/g) || []).length;
grantsNew === grantsPrev
  ? ok('права не изменились', `grant/revoke: ${grantsNew} (как в прод-версии ${grantsPrev})`)
  : bad('права расходятся с прод-версией', `нов ${grantsNew} / прод ${grantsPrev}`);

// 4. Снимок кладёт строки RPC как есть — поле доезжает без переименования.
const snap = read('scripts/build-events-snapshot.mjs');
/cards\.push\(row\)/.test(snap) && !/website:\s*row\./.test(snap)
  ? ok('снимок: карточки = строки RPC как есть')
  : bad('снимок переименовывает/теряет поля RPC');

// 5. Пререндер зовёт анкер с карточкой события.
/sourceLinkHtml\(ev,\s*lang\)/.test(read('scripts/seo-prerender.mjs'))
  ? ok('prerender: sourceLinkHtml(ev, lang)')
  : bad('prerender не зовёт анкер от ev');

// 6. SPA читает website и из RPC, и из снимка (кнопка билетов).
const api = read('src/lib/api.ts');
const spaHits = (api.match(/website:\s*(data|src)\.website/g) || []).length;
spaHits >= 2
  ? ok('SPA: website из RPC и из снимка', `${spaHits} маппинга`)
  : bad('SPA не читает website из обоих путей', `найдено ${spaHits}`);

// 7. Анкер: появляется при адресе, исчезает без него, один на страницу.
const card = { title: 'Тест', website: 'https://example.com/event/1' };
const html = sourceLinkHtml(card, 'ru');
const anchors = (html.match(/<a /g) || []).length;
const clean =
  anchors === 1 &&
  /rel="noopener nofollow" target="_blank"/.test(html) &&
  /Источник \/ Билеты/.test(html) &&
  sourceLinkHtml({ ...card, website: '' }, 'ru') === '' &&
  sourceLinkHtml({ ...card, website: 'javascript:alert(1)' }, 'ru') === '' &&
  /Source \/ Tickets/.test(sourceLinkHtml(card, 'en'));
clean ? ok('анкер: один, rel/target, RU+EN, без адреса пусто') : bad('анкер ведёт себя неверно', html);
sanitizeWebsite('https://ex.com/a?b=1&c=2') === 'https://ex.com/a?b=1&c=2'
  ? ok('адрес с & сохраняется целиком')
  : bad('адрес с & испорчен');

console.log(failed === 0 ? '\nКОНТРАКТ ПОЛЯ website: 100%' : `\nКОНТРАКТ: ${failed} провалов`);
process.exit(failed === 0 ? 0 : 1);
