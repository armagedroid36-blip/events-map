// dot-1288: архив пары «ночной вечер + копия со сдвинутой локальной датой»
// Класс (остаток 1286): одно событие в двух карточках, если у одной начало 21:00–23:59
// с концом после полуночи (end_date = start+1), а у другой — та же площадка, тот же
// нормализованный заголовок и город, но дата на 1 день позже и время 00:00–04:00.
// Причина: лента Cyprus Now хранит время в UTC, локальная дата ночного события
// уезжает на следующий день (12.12 23:00 → 13.12 01:00).
// Канон = карточка с полным интервалом (начало 21:00+ и end_time). DRY по умолчанию;
// APPLY=1 пишет (только active). SNAPSHOT=<events-full.json> — план по файлу, без базы.
// CONTROL=1 — синтетическая пара в план (проверка, что скрипт не слепой).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const TODAY = process.env.TODAY || new Date().toISOString().slice(0, 10);
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT || '';

const norm = (t) => String(t || '').toLowerCase()
  .replace(/[ё]/g, 'е')
  .replace(/[^a-zа-я0-9 ]/g, ' ')
  .replace(/\s+/g, ' ').trim();

const dnum = (s) => (s ? Date.parse(s + 'T00:00:00Z') : NaN);
const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
const hasRule = (r) => !!(r && (typeof r !== 'object' || Object.keys(r).length));
const alive = (c) => hasRule(c.recurrence) || ((c.end_date || c.start_date || '') >= TODAY);
const distM = (a, b) => {
  if (!Number.isFinite(a.lat) || !Number.isFinite(b.lat)) return Infinity;
  const dy = (a.lat - b.lat) * 111000;
  const dx = (a.lng - b.lng) * 111000 * Math.cos((a.lat * Math.PI) / 180);
  return Math.sqrt(dx * dx + dy * dy);
};

// ночная карточка-канон: начало 21:00–23:59, конец 00:00–06:00, интервал ровно 1 день
function isNightCanon(c) {
  const s = mins(c.start_time), e = mins(c.end_time);
  if (!Number.isFinite(s) || s < 21 * 60) return false;
  if (!Number.isFinite(e) || e > 6 * 60) return false;
  return dnum(c.end_date) - dnum(c.start_date) === 86400000;
}
// копия со сдвинутой датой: дата на 1 день позже, время 00:00–04:00
function isShiftCopy(c) {
  const s = mins(c.start_time);
  return Number.isFinite(s) && s <= 4 * 60;
}

function buildPlan(cards) {
  const groups = new Map();
  for (const c of cards) {
    const k = norm(c.title_ru || c.title) + '|' + (c.city || '');
    if (!c.id || c.id.length < 32) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const plan = [];
  for (const [key, g] of groups) {
    const live = g.filter(alive);
    if (live.length < 2) continue;
    for (const a of live) {
      if (!isNightCanon(a)) continue;
      for (const b of live) {
        if (b.id === a.id) continue;
        if (dnum(b.start_date) - dnum(a.start_date) !== 86400000) continue;
        if (!isShiftCopy(b)) continue;
        if (distM(a, b) > 1000) continue;              // гейт: та же площадка
        plan.push({ key, canon: a, dupe: b });
      }
    }
  }
  return plan;
}

function printPlan(plan, label) {
  console.log(`[${label}] пар-планов: ${plan.length}`);
  for (const p of plan) {
    const a = p.canon, b = p.dupe;
    console.log(`  канон ${a.id.slice(0, 8)} ${a.start_date}→${a.end_date || a.start_date} ${a.start_time}→${a.end_time || '--:--'} | ` +
      `архив ${b.id.slice(0, 8)} ${b.start_date} ${b.start_time || '--:--'} | ${String(b.title || '').slice(0, 46)}`);
    console.log(`        ${String(a.address || '—').slice(0, 55)} ↔ ${String(b.address || '—').slice(0, 55)} | ${b.website || '—'}`);
  }
}

async function fromSnapshot(file) {
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  return d.cards || d.events || [];
}

async function fromDb() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE;
  if (!url || !key) throw new Error('нет SUPABASE_URL / SUPABASE_SERVICE_ROLE (.env)');
  const { createClient } = await import('@supabase/supabase-js');
  const db = createClient(url, key, { auth: { persistSession: false } });
  const out = [];
  for (let off = 0; ; off += 200) {
    const { data, error } = await db.from('events')
      .select('id,title,title_ru,city,address,website,start_date,end_date,start_time,end_time,recurrence,lat,lng,status')
      .eq('status', 'active').order('start_date', { ascending: true, nullsFirst: false })
      .range(off, off + 199);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 200) break;
  }
  return out;
}

const main = async () => {
  let cards;
  if (SNAPSHOT) cards = await fromSnapshot(path.resolve(SNAPSHOT));
  else cards = await fromDb();
  if (CONTROL) {
    const id = () => crypto.randomUUID();
    const base = { city: 'Тест', title_ru: 'контроль ночной сдвиг', address: 'Test Club', website: null, recurrence: null, status: 'active', lat: 35.1, lng: 33.3 };
    cards = [...cards,
      { ...base, id: id(), title: 'control night', start_date: '2026-12-12', end_date: '2026-12-13', start_time: '23:00:00', end_time: '05:00:00' },
      { ...base, id: id(), title: 'control night', start_date: '2026-12-13', end_date: null, start_time: '01:00:00', end_time: null }];
  }
  const plan = buildPlan(cards);
  printPlan(plan, SNAPSHOT ? 'СНИМОК' : 'БАЗА');
  console.log(`ИТОГ: канонов ${new Set(plan.map((p) => p.canon.id)).size}, архивировать ${plan.length}`);
  if (CONTROL) {
    const hit = plan.filter((p) => p.key.startsWith('контроль ночной сдвиг'));
    console.log(hit.length === 1 ? 'КОНТРОЛЬ: PASS' : `КОНТРОЛЬ: FAIL (${hit.length})`);
    process.exit(hit.length === 1 ? 0 : 4);
  }
  if (!APPLY) { console.log('DRY: ничего не пишу (APPLY=1 для записи)'); return; }
  if (SNAPSHOT) throw new Error('APPLY вместе с SNAPSHOT запрещён');
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE;
  let ok = 0;
  for (const p of plan) {
    const res = await fetch(`${url}/rest/v1/events?id=eq.${p.dupe.id}&status=eq.active`, {
      method: 'PATCH',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({
        status: 'archived',
        auto_review: { verdict: 'reject', reason: 'duplicate-night-date-shift', canon: p.canon.id, by: 'dot-1288' },
      }),
    });
    const body = await res.text();
    if (res.ok && body.includes(p.dupe.id)) { ok++; console.log(`  archived ${p.dupe.id.slice(0, 8)} → канон ${p.canon.id.slice(0, 8)}`); }
    else console.log(`  ОШИБКА ${p.dupe.id.slice(0, 8)}: ${res.status} ${body.slice(0, 200)}`);
  }
  console.log(`ИТОГ APPLY: архивировано ${ok}/${plan.length}`);
};

main().catch((e) => { console.error('СБОЙ:', e.message); process.exit(2); });
