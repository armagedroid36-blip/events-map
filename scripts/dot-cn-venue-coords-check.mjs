// Юнит: координаты площадки записи Cyprus Now берутся из venue.lat/venue.lng,
// когда верхнеуровневые venue_lat/venue_lng пусты (они пусты у всех записей ленты).
// Запуск: DRY_RUN=1 node scripts/dot-cn-venue-coords-check.mjs
process.env.DRY_RUN = process.env.DRY_RUN || '1';
const { cnVenueCoords } = await import('./collect-cyprus.mjs');

let ok = 0, fail = 0;
const eq = (name, got, want) => {
  const g = Number.isNaN(got) ? 'NaN' : got;
  if (String(g) === String(want)) { ok++; console.log('  ok  ', name); }
  else { fail++; console.log('  FAIL', name, '— got', g, 'want', want); }
};

// боевая запись ленты (срез nicosia, «Breaking Bread The Documentary»)
let r = cnVenueCoords({
  venue_lat: null, venue_lng: null,
  venue: { name: 'KCineplex Strovolos', lat: 35.1436629, lng: 33.3437909 },
});
eq('nested lat', r.lat, 35.1436629);
eq('nested lng', r.lng, 33.3437909);

// верхний уровень приоритетнее вложенного
r = cnVenueCoords({ venue_lat: 34.7781598, venue_lng: 32.4232334, venue: { lat: 35.1436629, lng: 33.3437909 } });
eq('top-level wins lat', r.lat, 34.7781598);
eq('top-level wins lng', r.lng, 32.4232334);

// venue отсутствует / null — координат нет (фолбэк на геокодер адреса)
r = cnVenueCoords({ venue_lat: null, venue_lng: null, venue: null });
eq('no venue lat', r.lat, 'NaN');
eq('no venue lng', r.lng, 'NaN');

// пустые строки и нули — тоже «нет координат»
r = cnVenueCoords({ venue_lat: '', venue_lng: '', venue: { lat: 0, lng: '' } });
eq('empty lat', r.lat, 'NaN');
eq('empty lng', r.lng, 'NaN');

// мусорное значение вместо числа
r = cnVenueCoords({ venue: { lat: 'n/a', lng: 33.9 } });
eq('junk lat', r.lat, 'NaN');
eq('good lng', r.lng, 33.9);

console.log(`\n${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
