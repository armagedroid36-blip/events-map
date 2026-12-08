// dot-1366: бэкфилл фото у живых t.me-карточек с ПУСТЫМ photos.
// Корень: collect-tg.mjs persistTgPhoto() удаляет фото, если не смог залить копию
// в Storage (лимит 30 загрузок за прогон / отказ Storage) — карточка сохраняется
// без фото и по множеству `website` больше не пересобирается (131 живых t.me, с фото 10).
// Здесь: берём уже скачанные копии постов (dots/events/tg-photo-cache), заливаем в
// свой bucket photos/tg/<md5>.<ext> и PATCH photos=[публичный URL].
// Режимы: DRY (по умолчанию) / APPLY=1 / SNAPSHOT=<file> / CONTROL=1
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const LOCAL = process.env.LOCALAPPDATA || '';
const MAP = process.env.MAP || join(LOCAL, 'hermes', 'dots', 'events', 'tg-photo-map.json');
const CACHE = process.env.CACHE || join(LOCAL, 'hermes', 'dots', 'events', 'tg-photo-cache');
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT || join(LOCAL, 'Temp', 'dot1366-full.json');
const TODAY = new Date().toISOString().slice(0, 10);
const MIN_BYTES = 8000;

const URL_BASE = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE || '';
const BUCKET = 'photos';

const magic = (buf) => {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
};
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const snap = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
const cards = new Map((snap.cards || []).map((c) => [c.id, c]));
const live = (c) => !!c.recurrence || String(c.end_date || c.start_date || '').slice(0, 10) >= TODAY;

let map = JSON.parse(readFileSync(MAP, 'utf8'));
if (CONTROL) map = [...map, { id: '00000000-0000-0000-0000-000000000136', post: 'control', file: 'stub-control.jpg', size: 9000, kind: 'jpeg-outside' }];

console.log(`карточек в снимке ${cards.size}, записей в карте ${map.length}${APPLY ? '' : ' (DRY)'}`);

const plan = [];
const skip = { noCard: 0, notLive: 0, hasPhoto: 0, badFile: 0, stubKind: 0 };
for (const m of map) {
  const c = cards.get(m.id);
  if (!c) { skip.noCard++; console.log(`SKIP ${String(m.id).slice(0, 8)} нет в снимке`); continue; }
  if (!live(c)) { skip.notLive++; console.log(`SKIP ${String(m.id).slice(0, 8)} не живая`); continue; }
  const photos = Array.isArray(c.photos) ? c.photos.filter((p) => typeof p === 'string' && p) : [];
  if (photos.length) { skip.hasPhoto++; console.log(`SKIP ${String(m.id).slice(0, 8)} уже с фото`); continue; }
  if (m.kind && !EXT['image/' + m.kind]) { skip.stubKind++; console.log(`REJECT ${String(m.id).slice(0, 8)} не картинка (${m.kind})`); continue; }
  const file = join(CACHE, m.file || '');
  if (!m.file || !existsSync(file)) { skip.badFile++; console.log(`SKIP ${String(m.id).slice(0, 8)} файла нет в кэше`); continue; }
  const buf = readFileSync(file);
  const mime = magic(buf);
  if (!mime || buf.length < MIN_BYTES) { skip.stubKind++; console.log(`REJECT ${String(m.id).slice(0, 8)} файл ${buf.length}Б/${mime || 'не картинка'}`); continue; }
  plan.push({ id: c.id, title: String(c.title_ru || c.title || '').slice(0, 50), post: m.post, buf, mime, bytes: buf.length });
}

console.log(`к правке ${plan.length}; пропусков ${JSON.stringify(skip)}`);
for (const p of plan) console.log(`  PLAN ${p.id.slice(0, 8)} ${p.bytes}Б ${p.mime} ${p.post} | ${p.title}`);

if (!APPLY) {
  if (CONTROL) {
    const ctlRejected = !plan.some((p) => p.id === '00000000-0000-0000-0000-000000000136');
    console.log(ctlRejected ? 'CONTROL: PASS (заглушка не в плане)' : 'CONTROL: FAIL');
  }
  process.exit(0);
}
if (!URL_BASE || !KEY) { console.error('нет SUPABASE_URL/SUPABASE_SERVICE_ROLE'); process.exit(1); }

let ok = 0, fail = 0;
for (const p of plan) {
  const path = `tg/${createHash('md5').update(p.buf).digest('hex')}.${EXT[p.mime]}`;
  const up = await fetch(`${URL_BASE}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': p.mime, 'x-upsert': 'true' },
    body: p.buf,
  });
  if (!up.ok) { fail++; console.error(`UPLOAD_FAIL ${p.id.slice(0, 8)} ${up.status} ${(await up.text()).slice(0, 120)}`); continue; }
  const pub = `${URL_BASE}/storage/v1/object/public/${BUCKET}/${path}`;
  const res = await fetch(`${URL_BASE}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ photos: [pub] }),
  });
  const body = await res.text();
  if (!res.ok) { fail++; console.error(`PATCH_FAIL ${p.id.slice(0, 8)} ${res.status} ${body.slice(0, 120)}`); continue; }
  const row = JSON.parse(body)[0];
  if (!row || !(row.photos || []).includes(pub)) { fail++; console.error(`VERIFY_FAIL ${p.id.slice(0, 8)}`); continue; }
  ok++; console.log(`OK ${p.id.slice(0, 8)} → ${pub}`);
}
console.log(`итог: применено ${ok}, ошибок ${fail}`);
