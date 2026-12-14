// Общий страж «грубого пина» для сборщиков (запуск 1508).
//
// Зачем: внешние источники иногда отдают координаты, округлённые до градуса или
// десятых (35.0/33.0 у cyprus.bz, «ровные» точки у страниц площадок). Такой пин
// выглядит валидным (в bbox попадает), но уводит карточку на 10–37 км в поле.
// Правка 1506 закрыла это для страницы площадки bz; здесь правило вынесено в
// общий модуль, чтобы им же пользовались остальные сборщики (Балифорум).

/** Сколько знаков после запятой реально есть у числа. */
export function decimals(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 0;
  const s = String(x);
  if (!s.includes('.')) return 0;
  return s.split('.')[1].replace(/0+$/, '').length;
}

/**
 * true, если хотя бы одна координата грубее maxDecimals знаков.
 * По дизайну maxDecimals = 1: 34.7/33.2 — «где-то на острове», а не площадка.
 */
export function isCoarsePin(lat, lng, maxDecimals = 1) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return true;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return true;
  return Math.min(decimals(lat), decimals(lng)) <= maxDecimals;
}

/** Точка внутри прямоугольника [minLat, maxLat, minLng, maxLng]. */
export function inBbox(lat, lng, [minLat, maxLat, minLng, maxLng]) {
  return lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng;
}

// Бали с прилегающими островами (Нуса-Пенида, Лембонган).
export const BALI_BBOX = [-8.95, -8.05, 114.4, 115.75];

/**
 * Пин источника для Балифорама: годится, только если он не грубый.
 * Географическую принадлежность (OUT_OF_BALI) решает сборщик по району, а не этот страж:
 * событие действительно может быть за пределами Бали (кейс 06a81ebb — Джакарта),
 * и подмена его пина центром балийского района была бы новой ошибкой.
 */
export function usableBaliPin(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return !isCoarsePin(lat, lng);
}

/**
 * Пин ЛЮБОГО источника (карт-ссылка TG, лента, страница площадки): годится,
 * только если он не грубый. Отличие от usableBaliPin — только в названии:
 * географическую принадлежность тут тоже не проверяем, её решает сборщик.
 */
export function usableSourcePin(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return !isCoarsePin(lat, lng);
}

// Центр Бали — база для проверки «событие вообще на острове».
export const BALI_CENTER = [-8.4095, 115.1889];

/** Расстояние по большому кругу (км) от точки до центра Бали. */
export function kmFromBali(lat, lng) {
  const R = 6371;
  const dLat = ((lat - BALI_CENTER[0]) * Math.PI) / 180;
  const dLng = ((lng - BALI_CENTER[1]) * Math.PI) / 180;
  const la = (((lat + BALI_CENTER[0]) / 2) * Math.PI) / 180;
  return Math.hypot(dLat * R, dLng * R * Math.cos(la));
}

/** Порог «событие не на Бали»: 100 км — ближайшая суша (Ломбок/Ява) ближе. */
export const OUT_OF_ISLAND_KM = 100;

/**
 * Пин источника лежит далеко за Бали. Само по себе это НЕ повод менять пин:
 * в ленте Балифорума есть законные события Бали-брендов в Джакарте, и они получают
 * свою метку из OUT_OF_BALI. Страж нужен для другого случая (запуск 1541):
 * Балифорум отдал событие с БАЛИЙСКИМ районом в districtName, а точкой площадки
 * на Яве (The Backroom, Пурвокерто, 613 км) — без этого события нельзя ни
 * пометить Джакартой, ни поставить балийским пином.
 */
export function isOutOfIslandPin(lat, lng, limitKm = OUT_OF_ISLAND_KM) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return kmFromBali(lat, lng) > limitKm;
}
