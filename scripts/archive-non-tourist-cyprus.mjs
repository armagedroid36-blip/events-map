// Чистка уже опубликованных кипрских карточек «не для туристов»:
// политика/госвласть, деловые конференции, внутренние дела местного сообщества.
// Берёт events где country='cyprus' и status='active', прогоняет через правило
// NOT_FOR_TOURIST_CYPRUS (scripts/moderation-rules.mjs) и совпавшие по НАЗВАНИЮ
// переводит в status='archived' (не delete).
//
// Запуск:
//   DRY_RUN=1 node scripts/archive-non-tourist-cyprus.mjs   — только список
//   node scripts/archive-non-tourist-cyprus.mjs             — применить
// Переменные: SUPABASE_URL (или VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { detectCyprusNotTourist, isCyprusEvent } from './moderation-rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
if (!process.env.SUPABASE_SERVICE_ROLE) {
  const envPath = path.join(here, '..', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf('=');
      if (i < 1) continue;
      const key = t.slice(0, i).trim();
      if (!process.env[key]) process.env[key] = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    }
  }
}

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;
if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Нужны переменные: SUPABASE_URL, SUPABASE_SERVICE_ROLE');
  process.exit(1);
}

const DRY_RUN = process.env.DRY_RUN === '1';
const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const COLS = 'id,title,title_ru,title_en,description,description_ru,description_en,city,country,address,category_id,website,start_date,status';

async function fetchCyprusActive() {
  const rows = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await db
      .from('events')
      .select(COLS)
      .eq('country', 'cyprus')
      .eq('status', 'active')
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`Supabase: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

async function main() {
  const rows = await fetchCyprusActive();
  console.log(`Активных карточек Кипра: ${rows.length}`);

  const hits = [];
  for (const ev of rows) {
    if (!isCyprusEvent(ev)) continue;
    const d = detectCyprusNotTourist(ev);
    if (!d.title) continue; // только описание → review, не архивируем
    hits.push({
      id: ev.id,
      title: ev.title_ru || ev.title_en || ev.title || '',
      group: d.title.group,
      match: d.title.match,
    });
  }

  console.log(`Совпало по названию: ${hits.length}`);
  for (const h of hits) {
    console.log(`  ${DRY_RUN ? '[dry] ' : ''}${h.id.slice(0, 8)} | ${h.group} (${h.match}) | ${h.title.slice(0, 90)}`);
  }

  if (!hits.length) {
    console.log('Архивировать нечего.');
    return;
  }
  if (DRY_RUN) {
    console.log('[dry] Изменений не вносил. Для применения запусти без DRY_RUN=1.');
    return;
  }

  const ids = hits.map((h) => h.id);
  let archived = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { error } = await db.from('events').update({ status: 'archived' }).in('id', chunk);
    if (error) throw new Error(`архивация: ${error.message}`);
    archived += chunk.length;
  }
  console.log(`Архивировано (status=archived): ${archived}`);
}

main().catch((e) => {
  console.error('Ошибка:', e.message);
  process.exit(1);
});
