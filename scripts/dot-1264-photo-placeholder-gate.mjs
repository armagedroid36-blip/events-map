/**
 * Гейт 1264: фото-заглушки сайтов-источников в снимке витрины.
 *
 * Зачем: cyprus.bz отдаёт в og:image свой og-default.png (295 КБ), Rialto —
 * картинку coming_soon.png. Это не фото события, но они уезжали в полный
 * снимок (public/data/events-full.json) и раздували метрику with_photos:
 * замер 05.12.2026 — 1176 «с фото», из них 52 штуки og-default + 7 coming_soon.
 *
 * Что делает:
 *  1) читает прод-снимок (свежий HTTP, файл — фолбэк) и считает заглушки в СЫРЫХ
 *     карточках (состояние прода: так и должно быть >0, пока не пересобрали);
 *  2) прогоняет те же карточки через боевые normalizeFullCard/mergeNoDowngrade
 *     (merge с САМОЙ карточкой как эталоном — худший случай: «не понижать»
 *     может вернуть фото обратно) и считает, сколько заглушек ВЫЖИЛО. Норма 0;
 *  3) следит, что настоящие фото не потеряны: их число до/после совпадает.
 *
 * Запуск: node scripts/dot-1264-photo-placeholder-gate.mjs   (+ CONTROL=1)
 * SNAPSHOT_FILE=<путь> — взять снимок с диска вместо сети.
 * Exit: 0 всё чисто, 4 заглушки выжили / потеряны настоящие фото, 3 нет данных.
 */
import fs from 'node:fs';
import process from 'node:process';
import { normalizeFullCard, mergeNoDowngrade } from './lib/snapshot-merge.mjs';
import { isPlaceholderPhoto } from './event-photo.mjs';

const URL_FULL = 'https://mypins.site/data/events-full.json';
const CACHE = `${process.env.LOCALAPPDATA || process.env.TEMP}\\dot1264-full.json`;

function cardsOf(doc) {
  const list = Array.isArray(doc) ? doc : doc?.cards ?? doc?.events;
  return Array.isArray(list) ? list : null;
}

async function load() {
  if (process.env.SNAPSHOT_FILE) {
    const doc = JSON.parse(fs.readFileSync(process.env.SNAPSHOT_FILE, 'utf8'));
    return { doc, src: `файл ${process.env.SNAPSHOT_FILE}` };
  }
  try {
    const res = await fetch(`${URL_FULL}?cb=${Date.now()}`, {
      headers: { 'User-Agent': 'hermes-dot-events/1.0' },
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { doc: await res.json(), src: 'свежий с прода' };
  } catch (err) {
    console.log(`[гейт] сеть: ${err.message} — беру локальный снимок`);
    const doc = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    return { doc, src: `[КЭШ] ${CACHE}` };
  }
}

function photosOf(card) {
  const p = card?.photos;
  if (Array.isArray(p)) return p.filter((u) => typeof u === 'string' && u.trim());
  return typeof p === 'string' && p.trim() ? [p] : [];
}

function isPlaceholder(p) {
  return isPlaceholderPhoto(p);
}

/** Прогон боевыми функциями сборщика: normalize + merge эталоном «сама карточка». */
function rebuild(cards) {
  const out = [];
  for (const row of cards) {
    const card = normalizeFullCard(row);
    if (!card) continue;
    out.push(mergeNoDowngrade(card, card));
  }
  return out;
}

const CONTROL = process.env.CONTROL === '1';

async function main() {
  const { doc, src } = await load();
  let cards = cardsOf(doc);
  if (!cards || cards.length < 50) {
    console.log(`[гейт] СБОЙ ЗАМЕРА: карточек ${cards ? cards.length : 'нет'} (${src})`);
    process.exit(3);
  }
  if (CONTROL) {
    // Подставные карточки: настоящая, og-default, coming_soon, логотип.
    cards = cards.concat([
      { id: 'ctl-real', title: 'CTL real', photos: ['https://ex.com/uploads/poster-2026.jpg'], city: 'Лимасол, Кипр' },
      { id: 'ctl-og', title: 'CTL og', photos: ['https://cyprus.bz/og-default.png'], city: 'Лимасол, Кипр' },
      { id: 'ctl-soon', title: 'CTL soon', photos: ['https://rialto.interticket.com/images/articles/x/coming_soon_474x279.png'], city: 'Лимасол, Кипр' },
      { id: 'ctl-logo', title: 'CTL logo', photos: ['https://rave-pulse.com/wp-content/uploads/2024/09/utopia-logo.png'], city: 'Лимасол, Кипр' },
    ]);
  }

  const rawWithPhoto = cards.filter((c) => photosOf(c).length);
  const rawPlaceholders = cards.filter((c) => photosOf(c).some(isPlaceholder));
  const rawReal = rawWithPhoto.length - rawPlaceholders.length;

  const built = rebuild(cards);
  const builtWithPhoto = built.filter((c) => photosOf(c).length);
  const builtPlaceholders = built.filter((c) => photosOf(c).some(isPlaceholder));
  const builtReal = builtWithPhoto.length - builtPlaceholders.length;

  console.log(`[гейт] снимок: ${src}, карточек ${cards.length}`);
  console.log(`[гейт] СЫРЫЕ (прод): с фото ${rawWithPhoto.length}, заглушек ${rawPlaceholders.length}, настоящих ${rawReal}`);
  console.log(`[гейт] ПОСЛЕ сборщика: с фото ${builtWithPhoto.length}, заглушек ${builtPlaceholders.length}, настоящих ${builtReal}`);
  if (builtPlaceholders.length) {
    const by = {};
    for (const c of builtPlaceholders) {
      const u = photosOf(c).find(isPlaceholder);
      by[u] = (by[u] || 0) + 1;
    }
    console.log('[гейт] выжили:', JSON.stringify(by));
  }
  if (CONTROL) {
    // Контроль слепоты: детектор обязан пометить 3 подставные заглушки и НЕ
    // трогать настоящее фото; сборщик обязан снять их с карточки.
    const rawIds = new Set(rawPlaceholders.map((c) => c.id));
    const builtIds = new Set(builtPlaceholders.map((c) => c.id));
    const flagged = ['ctl-og', 'ctl-soon', 'ctl-logo'].every((id) => rawIds.has(id));
    const realKept = rawIds.has('ctl-real') === false && builtIds.has('ctl-real') === false;
    const ok = flagged && realKept && !builtIds.has('ctl-og') && !builtIds.has('ctl-soon') && !builtIds.has('ctl-logo');
    console.log(`[гейт] КОНТРОЛЬ: ${ok ? 'PASS (3/3 заглушки помечены и сняты, настоящее фото на месте)' : 'FAIL'}`);
    if (!ok) process.exit(4);
  }

  const lost = rawReal - builtReal;
  if (builtPlaceholders.length || lost !== 0) {
    console.log(`[гейт] ДЕФЕКТ: заглушек выжило ${builtPlaceholders.length}, настоящих фото потеряно ${lost}`);
    process.exit(4);
  }
  console.log('[гейт] ИТОГ: заглушек в снимке 0, настоящие фото сохранены');
}

main().catch((err) => {
  console.log(`[гейт] СБОЙ ЗАМЕРА: ${err.message}`);
  process.exit(3);
});
