// tg-photo-backfill: САМОВОССТАНАВЛИВАЮЩИЙ бэкфилл фото у живых t.me-карточек.
// Корень (1366): collect-tg.mjs удаляет фото, если не смог залить копию в Storage
// (лимит загрузок за прогон / отказ Storage). Карточка сохраняется без фото и по
// множеству `website` больше не пересобирается ⇒ фото теряется навсегда.
// Здесь: берём ЖИВЫЕ карточки с пустым photos и ссылкой t.me/<канал>/<id>,
// читаем og/embed-страницу поста, качаем картинку, заливаем копию в свой bucket
// photos/tg/<md5>.<ext> и PATCH photos=[публичный URL].
// Запускается шагом workflow ПОСЛЕ сбора (idempotent: карточки с фото пропускаются).
// Режимы: DRY (по умолчанию) / APPLY=1 / SNAPSHOT=<file> / CONTROL=1
// Ручки: MAX_CARDS (по умолчанию 40), MAX_MINUTES (6), TG_PROXY (http://127.0.0.1:10809)
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { imageFromEmbed } from './tg-embed-image.mjs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const MAX_CARDS = Number(process.env.MAX_CARDS || 40);
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 6);
const PROXY = process.env.TG_PROXY || '';
const TODAY = new Date().toISOString().slice(0, 10);
const MIN_BYTES = 8000;
const MAX_BYTES = 5 * 1024 * 1024;
const UA = 'Mozilla/5.0 (compatible; events-map/1.0)';

const URL_BASE = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE || '';
const BUCKET = 'photos';
const SNAPSHOT_URL = process.env.SNAPSHOT_URL || 'https://mypins.site/data/events-full.json';

const magic = (buf) => {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
};
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const live = (c) => !!c.recurrence || String(c.end_date || c.start_date || '').slice(0, 10) >= TODAY;

// Карточки: живая база, при отказе (402/сеть) — прод-снимок.
async function loadCards() {
  if (process.env.SNAPSHOT) {
    const snap = JSON.parse(readFileSync(process.env.SNAPSHOT, 'utf8'));
    console.log(`источник карточек: файл ${process.env.SNAPSHOT}`);
    return snap.cards || [];
  }
  try {
    const { createClient } = await import('@supabase/supabase-js');
    const db = createClient(URL_BASE, KEY, { auth: { persistSession: false } });
    const out = [];
    for (let from = 0; ; from += 500) {
      const { data, error } = await db.from('events')
        .select('id,title,title_ru,website,photos,status,start_date,end_date,recurrence')
        .eq('status', 'active').order('id', { ascending: true }).range(from, from + 499);
      if (error) throw new Error(`${error.code || ''} ${error.message || error}`);
      out.push(...data);
      if (data.length < 500) break;
    }
    console.log(`источник карточек: база, active ${out.length}`);
    return out;
  } catch (e) {
    console.warn(`база недоступна (${String(e.message || e).slice(0, 100)}) → прод-снимок`);
    const res = await fetch(SNAPSHOT_URL, { headers: { 'user-agent': UA } });
    if (!res.ok) throw new Error(`снимок недоступен: ${res.status}`);
    const snap = await res.json();
    console.log(`источник карточек: снимок ${SNAPSHOT_URL}, ${(snap.cards || []).length}`);
    return snap.cards || [];
  }
}

function posterOf(website) {
  const m = String(website || '').match(/^https?:\/\/t\.me\/([A-Za-z0-9_]{3,})\/(\d+)/);
  return m ? { channel: m[1], pid: m[2] } : null;
}

async function fetchText(url, ms = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, signal: ac.signal });
    if (!res.ok) return { status: res.status, text: '' };
    return { status: res.status, text: await res.text(), url: res.url };
  } catch (e) {
    return { status: 0, text: '', err: String(e.message || e) };
  } finally { clearTimeout(t); }
}

async function fetchBuf(url, ms = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, signal: ac.signal });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch { return null; } finally { clearTimeout(t); }
}

// Картинка поста: см. tg-embed-image.mjs (чистая функция, покрыта юнитом).

const cards = (await loadCards()).filter((c) => {
  const photos = Array.isArray(c.photos) ? c.photos.filter(Boolean) : [];
  return !photos.length && posterOf(c.website) && live(c);
});
if (CONTROL) cards.push({ id: 'control-1368', title: 'control', website: 'https://t.me/nonexistent_channel_1368/1', start_date: TODAY, photos: [] });

console.log(`кандидатов (живые, photos пуст, ссылка t.me): ${cards.length}, к обработке до ${MAX_CARDS}${APPLY ? '' : ' (DRY)'}`);

const deadline = Date.now() + MAX_MINUTES * 60 * 1000;
const plan = [];
const skip = { fetchFail: 0, noImage: 0, badImage: 0 };
for (const c of cards.slice(0, MAX_CARDS)) {
  if (Date.now() > deadline) { console.log('дедлайн по времени — остаток на следующий прогон'); break; }
  const p = posterOf(c.website);
  if (!p) continue;
  const page = await fetchText(`https://t.me/${p.channel}/${p.pid}?embed=1&mode=tme`);
  if (!page.text) { skip.fetchFail++; console.log(`SKIP ${String(c.id).slice(0, 8)} embed ${page.status || page.err}`); continue; }
  const src = imageFromEmbed(page.text);
  if (!src) { skip.noImage++; console.log(`SKIP ${String(c.id).slice(0, 8)} картинки в посте нет`); continue; }
  const buf = await fetchBuf(src);
  const mime = buf ? magic(buf) : null;
  if (!buf || !mime || buf.length < MIN_BYTES || buf.length > MAX_BYTES) {
    skip.badImage++; console.log(`SKIP ${String(c.id).slice(0, 8)} файл ${buf ? buf.length + 'Б' : 'не скачался'}/${mime || 'не картинка'}`); continue;
  }
  plan.push({ id: c.id, title: String(c.title_ru || c.title || '').slice(0, 50), post: `t.me/${p.channel}/${p.pid}`, buf, mime, bytes: buf.length });
  console.log(`  PLAN ${String(c.id).slice(0, 8)} ${buf.length}Б ${mime} ${p.channel}/${p.pid} | ${String(c.title_ru || c.title || '').slice(0, 50)}`);
}

console.log(`к правке ${plan.length}; пропусков ${JSON.stringify(skip)}`);
if (CONTROL) console.log(plan.some((x) => x.id === 'control-1368') ? 'CONTROL: FAIL (фейковая карточка в плане)' : 'CONTROL: PASS');

if (!APPLY) process.exit(0);
if (!URL_BASE || !KEY) { console.error('нет SUPABASE_URL/SUPABASE_SERVICE_ROLE'); process.exit(1); }

let ok = 0, fail = 0;
for (const p of plan) {
  const path = `tg/${createHash('md5').update(p.buf).digest('hex')}.${EXT[p.mime]}`;
  const up = await fetch(`${URL_BASE}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': p.mime, 'x-upsert': 'true' },
    body: p.buf,
  });
  if (!up.ok) { fail++; console.error(`UPLOAD_FAIL ${String(p.id).slice(0, 8)} ${up.status} ${(await up.text()).slice(0, 120)}`); continue; }
  const pub = `${URL_BASE}/storage/v1/object/public/${BUCKET}/${path}`;
  const res = await fetch(`${URL_BASE}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ photos: [pub] }),
  });
  const body = await res.text();
  if (!res.ok) { fail++; console.error(`PATCH_FAIL ${String(p.id).slice(0, 8)} ${res.status} ${body.slice(0, 120)}`); continue; }
  const row = JSON.parse(body)[0];
  if (!row || !(row.photos || []).includes(pub)) { fail++; console.error(`VERIFY_FAIL ${String(p.id).slice(0, 8)}`); continue; }
  ok++; console.log(`OK ${String(p.id).slice(0, 8)} → ${pub}`);
}
console.log(`итог: применено ${ok}, ошибок ${fail}`);
