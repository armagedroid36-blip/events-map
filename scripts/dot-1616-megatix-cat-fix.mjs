// 1616: живые свежие карточки Megatix с категорией 'lecture' — это фолбэк pickCategory
// (правило yoga/meditation/sound healing уводило в 'lecture', несматченное падало в 'lecture').
// Ремонт: resolveCategory(title) — правила + LLM-судья (category-llm), отказ судьи → 'lecture'.
// DRY по умолчанию, APPLY=1 — запись. Запуск из корня репо:
//   node --env-file=.env scripts/dot-1616-megatix-cat-fix.mjs [APPLY=1]
import fs from 'node:fs';
import path from 'node:path';
import { resolveCategory, pickCategory } from './collect-megatix.mjs';

const APPLY = process.env.APPLY === '1';
const envPath = path.join(process.cwd(), '.env');
const env = {};
for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const URL_ = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Accept-Encoding': 'identity', 'Content-Type': 'application/json' };

async function get(qs) {
  const r = await fetch(`${URL_}/rest/v1/events?${qs}`, { headers: H });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const rows = [];
for (let off = 0; off < 1000; off += 200) {
  const page = await get(
    `select=id,title,category_id,created_at,website&status=eq.active&category_id=eq.lecture&created_at=gte.2026-12-16&website=ilike.*megatix*&order=created_at.asc,id.asc&limit=200&offset=${off}`
  );
  rows.push(...page);
  if (page.length < 200) break;
}
console.log(`кандидатов (живые свежие Megatix, lecture): ${rows.length}`);

const plan = [];
for (const r of rows) {
  const rule = pickCategory(r.title);
  const cat = rule || (await resolveCategory(r.title, ''));
  plan.push({ id: r.id, title: r.title, from: r.category_id, to: cat, byRule: Boolean(rule) });
}
const dist = {};
for (const p of plan) dist[p.to] = (dist[p.to] || 0) + 1;
console.log('новое распределение:', JSON.stringify(dist));
console.log(`по правилам: ${plan.filter((p) => p.byRule).length}, по LLM: ${plan.filter((p) => !p.byRule && p.to !== 'lecture').length}, осталось lecture: ${plan.filter((p) => p.to === 'lecture').length}`);

let applied = 0, errors = 0;
for (const p of plan) {
  if (!APPLY) continue;
  const r = await fetch(`${URL_}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: { ...H, Prefer: 'return=representation' },
    body: JSON.stringify({ category_id: p.to }),
  });
  if (r.ok) applied++; else { errors++; console.log('Ошибка', p.title.slice(0, 40), r.status); }
}
if (APPLY) console.log(`применено ${applied}, ошибок ${errors}`);
else console.log('DRY (APPLY=1 для записи). Примеры:', plan.slice(0, 8).map((p) => `${p.title.slice(0, 35)} -> ${p.to}`).join(' | '));
