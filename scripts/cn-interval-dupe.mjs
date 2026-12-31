// Класс «CN-окно внутри живой bz-карточки-интервала» (замер 1917, 31.12.2026).
//
// Агрегатор Cyprus Now моделирует длинное событие (ярмарка, фестиваль, выставка)
// НЕСКОЛЬКИМИ окнами по 2-5 дней, а Cyprus.BZ держит то же событие одним
// интервалом. На карте это две-три точки на одного события, и штатный дедуп
// их не видит: названия на разных языках (RU↔EL), даты разные, адреса разные.
//
// Правило (по замеру 1917): CN-карточка считается дублем bz-интервала, только
// если совпали ВСЕ три признака — иначе правило даёт ложные склейки:
//   1) её дата начала лежит внутри интервала bz-карточки (интервал >= 2 дней);
//   2) пин в пределах 100 м (у музея Византии в 195 м идут ЧУЖИЕ выставки);
//   3) есть общее СОДЕРЖАТЕЛЬНОЕ слово названия (сверка темы, а не радиуса).
import { words, aliases, distanceM, hasCoords, cityKey } from './live-dupe-key.mjs';

export const CN_INTERVAL_MAX_M = 100;

const isBz = (r) => /cyprus\.bz/.test(String(r && r.website || ''));
const isCn = (r) => /cyprusnow\.app/.test(String(r && r.website || ''));

const day = (s) => String(s || '').slice(0, 10);
const spanDays = (a, b) => {
  const s = Date.parse(`${day(a)}T00:00:00Z`);
  const e = Date.parse(`${day(b)}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
  return Math.round((e - s) / 86400000);
};

function themeWords(r) {
  const cityToks = new Set(String(cityKey(r) || '').split(' ').filter(Boolean));
  const out = new Set();
  for (const a of aliases(r)) for (const w of words(a)) if (!cityToks.has(w)) out.add(w);
  return out;
}

// Возвращает { dupe, common, m } — чистая функция, пригодна для юнита и для dedupe.
export function cnWindowDupeOf(interval, cn) {
  const res = { dupe: false, common: [], m: null };
  if (!interval || !cn) return res;
  if (!isBz(interval) || !isCn(cn)) return res;
  if (!interval.end_date || spanDays(interval.start_date, interval.end_date) < 2) return res;
  const cs = day(cn.start_date);
  if (!cs || cs < day(interval.start_date) || cs > day(interval.end_date)) return res;
  if (!hasCoords(interval) || !hasCoords(cn)) return res;
  const m = distanceM(interval, cn);
  res.m = Math.round(m);
  if (!(m <= CN_INTERVAL_MAX_M)) return res;
  const a = themeWords(interval);
  const common = [...themeWords(cn)].filter((w) => a.has(w));
  res.common = common;
  res.dupe = common.length >= 1;
  return res;
}
