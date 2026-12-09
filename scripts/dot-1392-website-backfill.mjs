#!/usr/bin/env node
// Ремонт класса «живая карточка без ЕДИННОЙ внешней ссылки» (замер 1390: 10 живых без website,
// все Лимасол; слаг карточки — наш транслит, страница /event/<slug_en> даёт 404).
// Заполняем website страницей записи Cyprus Now. Связь установлена ПОПАРНО (дата+время+площадка),
// а не по названию — у «Ночь в раю» 3 карточки, у «Джек и бобовый стебель» 2.
//
// Арбитры (лента CN `?q=`, 09.12.2026; UTC → местное +2 ч):
//   382f32b4 Golden Boy NT Live — card 22.01 20:00 Rialto ↔ CN start_at 22.01T18:00Z (20:00) Rialto Municipal
//   0cd541eb Οικογένεια Άνταμς — card 02.02 20:30 Pattihio ↔ CN 01.02T18:30Z (20:30) Pattihio, series_count 3
//   7ef56cc0 / 9df476c2 Τζάκ και η Φασολιά — карточки 06.02 11:00 и 07.02 11:00 Pattihio ↔
//       тур-запись CN (start 14.11T09Z, end 07.02T13Z, «across cyprus») — окно тура покрывает обе даты
//   ca7b6d87 / 9681be3f / 35b31167 Μια Νύχτα στον παράδεισο — карточки 06/07/08.02 20:30 Pattihio ↔
//       тур-запись CN (start 27.11T18:30Z, end 08.02T18:30Z) — окно тура покрывает три вечера
//   a8458395 Rock opera «1984» — card 10.02 19:30 Pattihio ↔ CN 10.02T17:30Z (19:30) Pattihio
//   14a0fdd9 Андрей Ланьков — card 15.02 19:00, Лимасол ↔ CN 15.02T17:00Z (19:00) Limassol
//   bc33ceba International Christmas Music Festival — card 15.12 19:30 Rialto Theatre, Лимасол ↔
//       ОФИЦИАЛЬНАЯ билетная страница площадки rialto.interticket.com/program/international-christmas-music-festiva-3542:
//       «15 December 2026 | 19:30 | Rialto Theatre, Limassol … Organised by SYNERJOY» (страница 200, 442 КБ,
//       проверено напрямую 09.12.2026). В ленте CN записи нет; арбитр — страница самого зала.
// Все 7 уникальных страниц проверены: HTTP 200 (6 CN через прокси 10809, Rialto — напрямую).
//
// Режимы: DRY (по умолчанию) / APPLY=1 / SNAPSHOT=file / CONTROL=1 / QUEUE_OFF=1
//
// Очередь бэкфилла (dot-wrong-website-fix пишет dots/events/website-backfill-queue.json):
// карточки без ссылки, у которых арбитра не было в момент чистки 404-страницы. Скрипт читает
// её как ИСТОЧНИК ЦЕЛЕЙ: карточка из очереди попадает в план только если для неё есть запись
// в файле арбитров dots/events/website-backfill-resolutions.json ({ "<id или префикс>": { next, why } }).
// Без арбитра карточка остаётся в очереди (счётчик «ждут арбитра»), ссылка не выдумывается.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SNAP = process.env.SNAPSHOT || '';
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const today = new Date().toISOString().slice(0, 10);
const CN = 'https://cyprusnow.app/event/';

const TARGETS = [
  { id: '382f32b4-3738-4372-8a2b-8e04405c8f40', next: CN + 'golden-boy-nt-live-2027-01-22', why: 'дата+время+площадка совпали 22.01 20:00 Rialto' },
  { id: '0cd541eb-d145-45b1-b1ca-66a4a61120a7', next: CN + 'οικογένεια-άνταμς-2027-02-01', why: '20:30 Pattihio, запись — серия из 3 вечеров (на день раньше)' },
  { id: '7ef56cc0-f294-4ea2-8091-4d0939851502', next: CN + 'jack-and-the-beanstalk-children-s-theatre-show-across-cyprus-2026-11-14', why: 'тур-запись, окно до 07.02 покрывает 06.02 11:00' },
  { id: '9df476c2-7dcc-4ea6-99a9-c868dcf855c5', next: CN + 'jack-and-the-beanstalk-children-s-theatre-show-across-cyprus-2026-11-14', why: 'тур-запись, окно до 07.02 покрывает 07.02 11:00' },
  { id: 'ca7b6d87-a161-44f1-828a-ba2a5bf23726', next: CN + 'one-night-in-paradise-greek-comedy-theatre-tour-in-nicosia-2026-11-27', why: 'тур-запись, окно до 08.02 покрывает 06.02 20:30' },
  { id: '9681be3f-0b5e-42c7-b259-6f25269d88f9', next: CN + 'one-night-in-paradise-greek-comedy-theatre-tour-in-nicosia-2026-11-27', why: 'тур-запись, окно до 08.02 покрывает 07.02 20:30' },
  { id: '35b31167-1149-428b-8062-7f2d17b2af63', next: CN + 'one-night-in-paradise-greek-comedy-theatre-tour-in-nicosia-2026-11-27', why: 'тур-запись, окно до 08.02 покрывает 08.02 20:30' },
  { id: 'a8458395-2a16-4f59-949d-c704d6502334', next: CN + 'rock-opera-1984-2027-02-10', why: 'дата+время+площадка совпали 10.02 19:30 Pattihio' },
  { id: '14a0fdd9-09f2-4592-9309-2138aa56617f', next: CN + 'андрей-ланьков-в-лимасоле-восточная-азия-после-второй-мировой-реванш-рисовых-цивилизаций-2027-02-15', why: 'дата+время совпали 15.02 19:00' },
  { id: 'bc33ceba-3d0d-4ee8-a13b-065e2ff666c9', next: 'https://rialto.interticket.com/program/international-christmas-music-festiva-3542', why: 'страница зала: 15 December 2026 | 19:30 | Rialto Theatre, Limassol' },
].map((t) => ({ ...t, prefix: t.id.slice(0, 8) }));

const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();

const QUEUE_FILE = process.env.QUEUE_FILE || path.resolve('dots/events/website-backfill-queue.json');
const RES_FILE = process.env.RESOLUTIONS || path.resolve('dots/events/website-backfill-resolutions.json');
const QUEUE_OFF = process.env.QUEUE_OFF === '1';

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

// чистая функция: очередь карточек + карта арбитров -> цели. Без арбитра карточка не цель.
function queueTargetsFrom(queue, resolutions) {
  const cards = Array.isArray(queue?.cards) ? queue.cards : [];
  const res = resolutions && typeof resolutions === 'object' ? resolutions : {};
  const targets = [];
  let waiting = 0;
  for (const c of cards) {
    if (!c || !c.id) continue;
    if (c.status && c.status !== 'waiting') continue; // resolved/dropped не трогаем
    const r = res[c.id] || res[String(c.id).slice(0, 8)];
    if (!r || !r.next) { waiting++; continue; }
    targets.push({ id: c.id, prefix: String(c.id).slice(0, 8), next: r.next, why: r.why || 'очередь бэкфилла', fromQueue: true });
  }
  return { targets, waiting };
}

function isLive(c) {
  if (!c) return false;
  if (c.recurrence && typeof c.recurrence === 'object' && Object.keys(c.recurrence).length) return true;
  const d = c.end_date || c.start_date;
  return typeof d === 'string' && d.slice(0, 10) >= today;
}

let cards = null;
if (SNAP) {
  const snap = JSON.parse(readFileSync(SNAP, 'utf8'));
  cards = new Map((snap.cards || snap.events || []).map((c) => [c.id, c]));
}

const queue = QUEUE_OFF ? { cards: [] } : readJson(QUEUE_FILE, { cards: [] });
const qRes = QUEUE_OFF ? {} : readJson(RES_FILE, {});
const qPlan = queueTargetsFrom(queue, qRes);
const known = new Set(TARGETS.map((t) => t.id));
let targets = TARGETS.concat(qPlan.targets.filter((t) => !known.has(t.id)));
let queueWaiting = qPlan.waiting;

if (CONTROL) {
  // контроль: та же карточка, но «пустой» website подменён непустым — цель обязана отклониться
  targets = targets.concat([{ ...TARGETS[0], prefix: 'CTL', why: 'CONTROL' }]);
  // контроль очереди: без арбитра не цель, с арбитром — цель, resolved пропускается
  const qc = queueTargetsFrom(
    { cards: [
      { id: 'aaaaaaaa-1111-0000-0000-000000000000', status: 'waiting' },
      { id: 'bbbbbbbb-2222-0000-0000-000000000000', status: 'waiting' },
      { id: 'cccccccc-3333-0000-0000-000000000000', status: 'resolved' },
    ] },
    { bbbbbbbb: { next: 'https://example.org/e', why: 'CTL' } },
  );
  var queueControlOk = qc.waiting === 1 && qc.targets.length === 1 && qc.targets[0].id.startsWith('bbbbbbbb');
}

const plan = [];
const rejected = { notInSnapshot: 0, notLive: 0, websiteNotEmpty: 0, sameUrl: 0 };

for (const t of targets) {
  let card = null;
  if (cards) {
    card = cards.get(t.id) || [...cards.values()].find((x) => String(x.id).startsWith(t.prefix));
    if (!card) { rejected.notInSnapshot++; continue; }
    if (!isLive(card)) { rejected.notLive++; continue; }
    const w = String(card.website || '').trim();
    const ctl = t.why === 'CONTROL';
    if (ctl ? !w : !!w) { rejected.websiteNotEmpty++; continue; }
  }
  if (norm(t.next) === '') { rejected.sameUrl++; continue; }
  plan.push(t);
}

console.log(`[website] целей: ${targets.length} (таблица ${TARGETS.length}, из очереди ${targets.length - TARGETS.length}), к правке: ${plan.length}`);
console.log(`[website] очередь бэкфилла: карточек ${Array.isArray(queue.cards) ? queue.cards.length : 0}, с арбитром ${qPlan.targets.length}, ждут арбитра ${queueWaiting}${QUEUE_OFF ? ' (QUEUE_OFF)' : ''}`);
console.log(`[website] отклонено: нет в снимке ${rejected.notInSnapshot}, не живая ${rejected.notLive}, website уже занят ${rejected.websiteNotEmpty}, пустой адрес ${rejected.sameUrl}`);
for (const p of plan) console.log(`  + ${p.prefix} → ${p.next}  (${p.why})`);

if (CONTROL) {
  const ctlIn = plan.some((p) => p.why === 'CONTROL');
  const ok = !ctlIn && rejected.websiteNotEmpty > 0 && queueControlOk;
  console.log(`[CONTROL] ${ok ? 'PASS' : 'FAIL'}: контрольная запись ${ctlIn ? 'ПРОШЛА (плохо)' : 'отклонена'}, очередь-логика ${queueControlOk ? 'ok' : 'СЛОМАНА'} (без арбитра не цель, с арбитром цель, resolved пропущен)`);
  process.exit(ok ? 0 : 1);
}

if (!APPLY) {
  console.log('[DRY] ничего не записано. APPLY=1 для записи.');
  process.exit(0);
}

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE || process.env.SUPABASE_SERVICE_KEY;
if (!URL_ || !KEY) {
  console.error('Нет SUPABASE_URL / SUPABASE_SERVICE_ROLE (запускать с --env-file=.env)');
  process.exit(1);
}
const HDR = { 'Content-Type': 'application/json', Prefer: 'return=representation' };
HDR.apikey = KEY;
HDR.Authorization = `Bearer ${KEY}`;

let done = 0;
let failed = 0;
for (const p of plan) {
  const res = await fetch(`${URL_}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: HDR,
    body: JSON.stringify({ website: p.next }),
  });
  if (!res.ok) {
    failed++;
    console.error(`  ! ${p.prefix} HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    continue;
  }
  const rows = await res.json();
  if (rows.length === 1 && norm(rows[0].website) === norm(p.next)) done++;
  else { failed++; console.error(`  ! ${p.prefix} строка не вернулась (правка не применилась)`); }
}
// карточки из очереди, которым ссылка записана, помечаем resolved (очередь — не свалка)
const fixedQueueIds = new Set(plan.filter((p) => p.fromQueue).map((p) => p.id));
if (fixedQueueIds.size) {
  const q = readJson(QUEUE_FILE, { cards: [] });
  let marked = 0;
  for (const c of (Array.isArray(q.cards) ? q.cards : [])) {
    if (c && fixedQueueIds.has(c.id) && c.status !== 'resolved') {
      c.status = 'resolved';
      c.resolved_at = new Date().toISOString();
      marked++;
    }
  }
  q.updated_at = new Date().toISOString();
  if (APPLY && marked) writeFileSync(QUEUE_FILE, JSON.stringify(q, null, 2) + '\n', 'utf8');
  console.log(`[APPLY] очередь бэкфилла: закрыто ${marked} карточек из ${fixedQueueIds.size}`);
}
console.log(`[APPLY] записано ${done}, ошибок ${failed}, план ${plan.length}`);
process.exit(failed ? 1 : 0);
