// Ремонт карточки, чья ссылка ведёт на страницу ДРУГОГО события источника.
// Приём: если своей страницы у источника нет (слаг 404), а сохранённая ссылка
// принадлежит другому живому событию — ссылка заменяется арбитром (`replacement`),
// а если замены нет — карточка попадает в очередь бэкфилла
// (dots/events/website-backfill-queue.json), чтобы не стать тупиком без ссылки.
// Страховки: карточка active, ссылка ровно ожидаемая, этой же страницей владеет
// другая живая карточка с ДРУГОЙ датой, у самой карточки дата не совпадает с датой
// в слаге страницы. DRY по умолчанию. node --env-file=.env scripts/dot-wrong-website-fix.mjs
import { createClient } from '@supabase/supabase-js';
import { selectAll } from './db-rows.mjs';
import fs from 'node:fs';
import path from 'node:path';

// Правило 1392/1394: ссылку НЕ очищаем «в никуда». У правки обязана быть замена
// (`replacement`); если её нет — карточка попадает в очередь бэкфилла, иначе на карте
// остаётся тупик без единой внешней ссылки (класс 1390: 10 таких карточек).
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const LIVE = new Set(['active', 'moderation', 'needs_changes']);
const QUEUE_FILE = path.resolve('dots/events/website-backfill-queue.json');

const FIXES = [
  {
    id: 'ca50fa0e',
    website: 'https://cyprusnow.app/event/aproetimatos-stand-up-comedy-night-at-karanti-bar-2026-10-21',
    owner: '5782b262',
    replacement: null, // своей страницы у CN нет: арбитр не найден -> очередь бэкфилла
    why: 'страница Karanti Bar 21.10 (карточка 5782b262), а карточка — «The One MOM Show», Sonhe Bar, 23.10; своей страницы у CN нет (?q=one mom / krystal / sonhe -> 0, слаг-кандидаты 404, в sitemap ленты страницы нет)',
  },
];

const urlOk = (u) => typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u);

// Чистая функция решения (без базы) — её проверяет CONTROL.
function decide(card, owner, fix) {
  if (!card) return { action: 'reject', reason: 'карточка не найдена' };
  if (card.status !== 'active') return { action: 'reject', reason: `статус ${card.status}` };
  if (card.website !== fix.website) return { action: 'reject', reason: 'ссылка не совпадает с ожидаемой' };
  if (!owner) return { action: 'reject', reason: 'карточка-владелец страницы не найдена' };
  if (!LIVE.has(owner.status)) return { action: 'reject', reason: `карточка-владелец страницы в статусе ${owner.status}` };
  if (owner.website !== fix.website) return { action: 'reject', reason: 'владелец страницы ссылается на другую страницу' };
  if (owner.start_date === card.start_date) return { action: 'reject', reason: 'у обеих одна дата' };
  let slugDate = '';
  try { slugDate = (decodeURIComponent(fix.website).match(/-(\d{4}-\d{2}-\d{2})\/?$/) || [])[1] || ''; } catch {}
  if (slugDate && slugDate === card.start_date) return { action: 'reject', reason: 'дата в слаге совпадает с датой карточки' };
  if (fix.replacement !== null && fix.replacement !== undefined) {
    if (!urlOk(fix.replacement)) return { action: 'reject', reason: 'замена не похожа на URL' };
    if (fix.replacement === fix.website) return { action: 'reject', reason: 'замена совпадает со старой ссылкой' };
    return { action: 'replace', website: fix.replacement, reason: 'есть арбитр-замена' };
  }
  return { action: 'clear+queue', website: null, reason: 'замены нет -> снять ссылку и поставить в очередь бэкфилла' };
}

function readQueue() {
  try { const j = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); return Array.isArray(j.cards) ? j : { cards: [] }; }
  catch { return { cards: [] }; }
}

function enqueue(card, fix) {
  const q = readQueue();
  if (!q.cards.some((c) => c.id === card.id)) {
    q.cards.push({
      id: card.id, title: card.title, start_date: card.start_date, start_time: card.start_time ?? null,
      city: card.city ?? null, removed_website: fix.website, why: fix.why,
      added_at: new Date().toISOString(), status: 'waiting',
    });
  }
  q.updated_at = new Date().toISOString();
  if (APPLY) fs.writeFileSync(QUEUE_FILE, JSON.stringify(q, null, 2) + '\n', 'utf8');
  return q.cards.length;
}

if (CONTROL) {
  const base = { id: 'x', status: 'active', website: 'https://cyprusnow.app/event/foo-2026-10-21', start_date: '2026-10-23', title: 'T' };
  const own = { id: 'y', status: 'active', website: base.website, start_date: '2026-10-21' };
  const mk = (o) => ({ ...base, ...o });
  const cases = [
    ['чужой владелец, замены нет -> очередь', decide(base, own, { website: base.website, replacement: null }), 'clear+queue'],
    ['чужой владелец, замена есть -> replace', decide(base, own, { website: base.website, replacement: 'https://cyprusnow.app/event/one-mom-2026-10-23' }), 'replace'],
    ['замена = старый URL -> reject', decide(base, own, { website: base.website, replacement: base.website }), 'reject'],
    ['замена не URL -> reject', decide(base, own, { website: base.website, replacement: 'нет страницы' }), 'reject'],
    ['архивная карточка -> reject', decide(mk({ status: 'archived' }), own, { website: base.website, replacement: null }), 'reject'],
    ['у обеих одна дата -> reject', decide(base, { ...own, start_date: base.start_date }, { website: base.website, replacement: null }), 'reject'],
    ['дата в слаге = дате карточки -> reject', decide(mk({ start_date: '2026-10-21' }), own, { website: base.website, replacement: null }), 'reject'],
  ];
  let ok = 0, fail = 0;
  for (const [name, got, want] of cases) {
    const pass = got.action === want;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${name} -> ${got.action}`);
    pass ? ok++ : fail++;
  }
  console.log(`CONTROL: ${ok} ok, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

const db = createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE);
const rows = await selectAll(db, 'events', '*');
const byId = new Map(rows.map((r) => [String(r.id).slice(0, 8), r]));

let applied = 0, queued = 0, errors = 0;
for (const f of FIXES) {
  const card = byId.get(f.id), owner = byId.get(f.owner);
  const d = decide(card, owner, f);
  if (d.action === 'reject') { console.log(`ОТКЛОНЕНО ${f.id}: ${d.reason}`); continue; }

  console.log(`FIX OK ${f.id}: ${card.title} -> ${d.action} (${d.reason})`);
  console.log(`   ${card.start_date} ${card.start_time} | ${card.address} | ${card.lat},${card.lng}`);
  console.log(`   ссылка уходит: ${f.website}`);
  console.log(`   владелец страницы: ${f.owner} | ${owner.title} | ${owner.start_date}`);
  console.log(`   почему: ${f.why}`);
  if (d.action === 'clear+queue') console.log(`   замена: нет -> карточка уйдёт в очередь бэкфилла ${QUEUE_FILE}`);
  if (!APPLY) { console.log('   DRY: запись не делается (APPLY=1 для применения)'); continue; }
  const { data, error } = await db.from('events').update({ website: d.website }).eq('id', card.id).select('id, website, status, start_date, lat, lng');
  if (error) { console.log(`   ОШИБКА: ${error.message}`); errors++; continue; }
  if (!data?.length) { console.log('   ОШИБКА: 0 строк обновлено'); errors++; continue; }
  applied++;
  if (d.action === 'clear+queue') queued = enqueue(card, f);
  console.log(`   применено: ${data[0].id.slice(0, 8)} website=${data[0].website} status=${data[0].status} start_date=${data[0].start_date} ${data[0].lat},${data[0].lng}`);
}
console.log(`Итог: применено ${applied}, в очереди бэкфилла ${queued || readQueue().cards.length}, ошибок ${errors}, карточек ${FIXES.length}${APPLY ? '' : ' (DRY)'}`);
