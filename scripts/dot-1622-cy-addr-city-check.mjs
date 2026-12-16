// Юнит «метка города Кипра по АДРЕСУ карточки» (класс 16.12.2026, карточка bz
// «Как справиться с ментальной усталостью от ИИ» 3fcd/40a4: city «Лимасол, Кипр»,
// адрес источника «Пафос», описание «в Пафосе»; геокодер вернул дом в Лимасоле и
// правило «city по точке» согласилось с ошибочным пином).
// Правило: адрес называет РОВНО ОДИН канон-город — метка ставится по адресу;
// несколько городов (сводка тура) или ни одного — адрес не арбитр.
// Запуск: node scripts/dot-1622-cy-addr-city-check.mjs  (DRY_RUN=1 обязателен)
process.env.DRY_RUN = '1';
const { canonCitiesInAddress, addrCityConflict } = await import('./collect-cyprus.mjs');

const cases = [
  // кейс-эталон: адрес «Пафос» — ровно один канон
  { name: 'bz Пафос', addr: 'Пафос', want: ['Пафос'] },
  { name: 'bz Пафос, Кипр', addr: 'Пафос, Кипр', want: ['Пафос'] },
  { name: 'английский Paphos', addr: 'Rise Society, Paphos', want: ['Пафос'] },
  { name: 'Lemesos', addr: 'Мarkideio? no', want: [] },
  { name: 'Limassol street', addr: 'Axiou, Agia Fylaxis, 3042 Limassol', want: ['Лимасол'] },
  // сводка тура: городов больше одного ⇒ адрес арбитром метки не является
  { name: 'сводка тура 4 города', addr: 'Λευκωσία, Λεμεσός, Αμμόχωστος, Πάφος', want: ['Никосия', 'Пафос', 'Фамагуста'] },
  { name: 'два канона', addr: 'Лимасол, Пафос', want: ['Лимасол', 'Пафос'] },
  { name: 'город не назван', addr: 'Andrea Geroudi 6, Kato Pervolia', want: [] },
  { name: 'пустой адрес', addr: '', want: [] },
  { name: 'null', addr: null, want: [] },
  { name: 'подстрока-ловушка', addr: 'Polisson 12, Пафос', want: ['Пафос'] },
  { name: 'Ая-Напа', addr: 'Ayia Napa, Famagusta', want: ['Фамагуста', 'Ая-Напа'] },
];

let fail = 0;
for (const c of cases) {
  const got = canonCitiesInAddress(c.addr);
  const ok = JSON.stringify(got) === JSON.stringify(c.want);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}: «${c.addr}» -> [${got}] want [${c.want}]`);
  if (!ok) fail++;
}
console.log(`\nИТОГ: ${cases.length - fail} ok / ${fail} fail`);

// Решение правила (метка vs адрес): спор = ровно один чужой канон в адресе
const c2 = [
  { name: 'кейс 1620: Лимасол + Пафос', city: 'Лимасол, Кипр', addr: 'Пафос', want: 'Пафос' },
  { name: 'кейс 1610: Полис + Пафос, Кипр', city: 'Полис, Кипр', addr: 'Пафос, Кипр', want: 'Пафос' },
  { name: 'метка совпадает с адресом', city: 'Лимасол, Кипр', addr: 'Axiou, Limassol', want: '' },
  { name: 'сводка тура — не спор', city: 'Никосия, Кипр', addr: 'Λευκωσία, Λεμεσός, Πάφος', want: '' },
  { name: 'Famagusta Gate в Никосии — спор (ловушка имени)', city: 'Никосия, Кипр', addr: 'Famagusta Gate, Famagusta', want: 'Фамагуста' },
];
let fail2 = 0;
for (const c of c2) {
  const got = addrCityConflict(c.city, c.addr);
  const ok = got === c.want;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}: -> «${got}» want «${c.want}»`);
  if (!ok) fail2++;
}
console.log(`ПРАВИЛО: ${c2.length - fail2} ok / ${fail2} fail`);
process.exit(fail || fail2 ? 1 : 0);
