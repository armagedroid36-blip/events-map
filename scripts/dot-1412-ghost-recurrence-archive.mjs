// dot-1412: архив «карточек-призраков» — регулярное событие, чья серия ЗАКОНЧИЛАСЬ
// (end_date в прошлом, все даты источника прошли), но фронт по seriesHorizon()
// считает прошедший end_date «окном объявления» и показывает карточку как предстоящую
// (daily — ровно «сегодня», weekly — ближайший день недели) до +90 дней.
//
// Арбитры (проверено 11.12.2026):
//  870e4cea «Быстрые свидания» (Чангу, daily, 26.11): лента Балифорума
//    baliforum.ru/api/v1/events/bystrye-svidaniya-1 -> eventDates 07.12 19:00, 08.12, 09.12
//    (все прошли), т.е. серия кончилась, карточка печатает «сегодня» вечно.
//  2738192a «Терапевтический книжный клуб» (Дананг, weekly [4], 05.11->26.11): пост
//    t.me/danang_afisha/6074 — «5, 12, 19 и 26 ноября», четыре четверга, все прошли.
//
// Режимы: DRY (по умолчанию, читает SNAPSHOT), APPLY=1 (PATCH status=archived),
//   SNAPSHOT=<json>, CONTROL=1 (подмешивает живую карточку с будущим end_date —
//   обязана быть отклонена).

import { readFileSync } from 'node:fs';

const TARGETS = [
  {
    id: '870e4cea-0000-0000-0000-000000000000', // префикс 870e4cea
    prefix: '870e4cea',
    title: 'Быстрые свидания',
    why: 'лента Балифорума: eventDates 07–09.12.2026, все прошли; карточка daily 26.11 печатает «сегодня» вечно',
  },
  {
    id: '2738192a-0000-0000-0000-000000000000', // префикс 2738192a
    prefix: '2738192a',
    title: 'Терапевтический книжный клуб',
    why: 'пост t.me/danang_afisha/6074: «5, 12, 19 и 26 ноября» — четыре четверга, все прошли',
  },
];

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT || 'dot1412-full.json';
const today = new Date().toISOString().slice(0, 10);

const cards = (() => {
  const d = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
  return d.cards || d.events || [];
})();

function byPrefix(p) {
  return cards.filter((c) => String(c.id || '').replace(/-/g, '').toLowerCase().startsWith(p.toLowerCase()));
}

const targets = [...TARGETS];
if (CONTROL) {
  // контроль идёт через ТЕ ЖЕ гейты: берём регулярку с БУДУЩИМ end_date —
  // она обязана быть отклонена («end_date не в прошлом»).
  const host = cards.find((c) => c.recurrence && !(c.end_date && c.end_date < today));
  if (!host) { console.log('CONTROL FAIL — в снимке нет регулярки с непрошедшим концом'); process.exit(1); }
  targets.push({ prefix: String(host.id).slice(0, 8), title: host.title || '', why: 'контроль', control: true });
}

const plan = [];
const rejected = [];
for (const t of targets) {
  const hits = byPrefix(t.prefix);
  if (hits.length !== 1) { rejected.push([t.prefix, `в снимке ${hits.length} карточек`]); continue; }
  const c = hits[0];
  const end = c.end_date || '';
  const live = (c.end_date || c.start_date) >= today || !!c.recurrence;
  if (!c.recurrence) { rejected.push([t.prefix, 'нет recurrence — не цель этого класса']); continue; }
  if (!live) { rejected.push([t.prefix, 'не живая']); continue; }
  if (!end || end >= today) { rejected.push([t.prefix, `end_date ${end || 'пуст'} не в прошлом`]); continue; }
  plan.push({ ...t, id: c.id, sheet: { start: c.start_date, end, freq: c.recurrence.freq, days: c.recurrence.days, city: c.city } });
}

const controlLeak = CONTROL && plan.some((p) => p.control);

console.log(`Снимок ${SNAPSHOT}: карточек ${cards.length}, сегодня ${today}`);
for (const p of plan) {
  console.log(`  ПЛАН ${p.id.slice(0, 8)} | ${(p.title || '').slice(0, 40)} | ${p.sheet.start} -> ${p.sheet.end} ${p.sheet.freq} ${JSON.stringify(p.sheet.days || null)} | ${p.sheet.city || ''}`);
}
for (const r of rejected) console.log(`  ОТКЛОНЕНО ${r[0]}: ${r[1]}`);
console.log(`ИТОГ: к архивации ${plan.length}, отклонено ${rejected.length}${CONTROL ? ` (CONTROL ${controlLeak ? 'FAIL — контроль прошёл гейты' : 'PASS — контроль отклонён'})` : ''}`);
if (controlLeak) process.exit(1);
if (!APPLY) { console.log('DRY — запись не выполнялась'); process.exit(0); }

const URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
if (!URL || !KEY) { console.error('ОТКАЗ: нет SUPABASE_URL/SUPABASE_SERVICE_ROLE в env (.env)'); process.exit(1); }

let ok = 0, fail = 0;
for (const p of plan) {
  if (p.prefix === 'CONTROL') {
    const r = await fetch(`${URL}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
      method: 'PATCH',
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ auto_review: { verdict: 'reject', reason: 'control: регулярка-призрак, end_date в прошлом', at: new Date().toISOString() } }),
    });
    const rows = await r.json().catch(() => []);
    console.log(rows.length ? '  CONTROL FAIL — контрольная запись применилась' : '  CONTROL PASS — контрольная карточка не тронута');
    continue;
  }
  const body = {
    status: 'archived',
    auto_review: {
      verdict: 'reject',
      reason: `регулярка-призрак: ${p.why}`,
      rule: 'dot-1412-ghost-recurrence',
      at: new Date().toISOString(),
    },
  };
  const r = await fetch(`${URL}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(body),
  });
  const rows = await r.json().catch(() => []);
  if (r.ok && rows.length === 1 && rows[0].status === 'archived') { ok += 1; console.log(`  OK ${p.id.slice(0, 8)} -> archived`); }
  else { fail += 1; console.log(`  FAIL ${p.id.slice(0, 8)} status=${r.status} rows=${rows.length}`); }
}
console.log(`ПРИМЕНЕНО: ok ${ok}, fail ${fail}`);
process.exit(fail ? 1 : 0);
