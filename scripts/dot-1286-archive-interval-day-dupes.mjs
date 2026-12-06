// dot-1286: архив «карточка-сезон + её однодневные/под-интервальные копии»
// Класс (замер 1286, прод-снимок 23:29:56Z): 10 групп, 10 лишних карточек одного события.
// Канон = карточка с САМЫМ ШИРОКИМ интервалом (не теряет даты), копии = карточки того же
// нормализованного названия и города, чей интервал ЦЕЛИКОМ внутри интервала канона.
// DRY по умолчанию; APPLY=1 пишет (только active). SNAPSHOT=<events-full.json> — план по файлу,без базы.
// CONTROL=1 — синтетическая пара в план (проверка,что скрипт не слепой).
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
const hasRule = (r) => !!(r && (typeof r !== 'object' || Object.keys(r).length));
const alive = (c) => hasRule(c.recurrence) || ((c.end_date || c.start_date || '') >= TODAY);
const span = (c) => {
  const s = dnum(c.start_date), e = dnum(c.end_date || c.start_date);
  return Number.isFinite(s) && Number.isFinite(e) ? Math.round((e - s) / 86400000) : 0;
};

function buildPlan(cards) {
  const groups = new Map();
  for (const c of cards) {
    const k = norm(c.title_ru || c.title) + '|' + (c.city || '');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const plan = [];
  for (const [key, g] of groups) {
    const live = g.filter(alive);
    if (live.length < 2) continue;
    const canon = [...live].sort((a, b) => span(b) - span(a))[0];
    if (span(canon) < 3) continue;                    // гейт: канон обязан быть интервальным
    const cs = dnum(canon.start_date), ce = dnum(canon.end_date || canon.start_date);
    for (const c of live) {
      if (c.id === canon.id) continue;
      const s = dnum(c.start_date), e = dnum(c.end_date || c.start_date);
      if (!(s >= cs && e <= ce)) continue;            // гейт: интервал копии внутри канона
      const venues = [canon, c].map((x) => norm(x.address)).filter(Boolean);
      plan.push({ key, canon, dupe: c, venues });
    }
  }
  return plan;
}

function printPlan(plan, label) {
  console.log(`[${label}] групп-планов: ${plan.length}`);
  for (const p of plan) {
    const a = p.canon, b = p.dupe;
    console.log(`  канон ${a.id.slice(0, 8)} ${a.start_date}→${a.end_date || a.start_date} ${a.start_time || '--:--'} | ` +
      `архив ${b.id.slice(0, 8)} ${b.start_date}→${b.end_date || b.start_date} ${b.start_time || '--:--'} | ${String(b.title || '').slice(0, 50)}`);
    console.log(`        адрес канона: ${String(a.address || '—').slice(0, 60)} | копии: ${String(b.address || '—').slice(0, 60)} | ${b.website || '—'}`);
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
      .select('id,title,title_ru,city,address,website,start_date,end_date,start_time,end_time,recurrence,status')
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
    const base = { city: 'Тест', title_ru: 'контроль интервал копия', address: 'Test Hall', website: null, start_time: '18:00:00', end_time: null, recurrence: null, status: 'active' };
    cards = [...cards,
      { ...base, id: id(), title: 'control span', start_date: '2026-12-01', end_date: '2026-12-20' },
      { ...base, id: id(), title: 'control day', start_date: '2026-12-10', end_date: '2026-12-11' }];
  }
  const plan = buildPlan(cards);
  printPlan(plan, SNAPSHOT ? 'СНИМОК' : 'БАЗА');
  console.log(`ИТОГ: канонов ${new Set(plan.map((p) => p.canon.id)).size}, архивировать ${plan.length}`);
  if (CONTROL) {
    const hit = plan.filter((p) => p.key.startsWith('контроль интервал копия'));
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
        auto_review: { verdict: 'reject', reason: 'duplicate-interval-copy', canon: p.canon.id, by: 'dot-1286' },
      }),
    });
    const body = await res.text();
    if (res.ok && body.includes(p.dupe.id)) { ok++; console.log(`  archived ${p.dupe.id.slice(0, 8)} → канон ${p.canon.id.slice(0, 8)}`); }
    else console.log(`  ОШИБКА ${p.dupe.id.slice(0, 8)}: ${res.status} ${body.slice(0, 200)}`);
  }
  console.log(`ИТОГ APPLY: архивировано ${ok}/${plan.length}`);
};

main().catch((e) => { console.error('СБОЙ:', e.message); process.exit(2); });
