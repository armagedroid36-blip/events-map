// Юнит: класс «одно название — посимвольный префикс другого» (prefixName в liveDupeMatch).
// Кейсы: Winter Wonderland (CN↔bz, 22.12.2026, снят 1697) и Klirou Atovrisi 2027 (CN↔bz, 21.03.2027, снят 1695)
// — настоящие дубли; 4 контроля — гейт места/времени/дня и короткий алиас с 1 значимым словом.
import { liveDupeMatch, prefixName } from './live-dupe-key.mjs';

const mk = (o) => ({
  id: o.id, title: o.title, title_ru: o.title_ru || null, title_en: o.title_en || null,
  city: o.city || 'Лимасол, Кипр', address: o.address || null,
  lat: o.lat ?? 34.6796979, lng: o.lng ?? 33.0461632,
  start_date: o.start_date || '2026-12-22', start_time: o.start_time || '20:00:00',
  end_date: o.end_date || null,
});

const cases = [
  {
    name: 'ВЕРНАЯ: Winter Wonderland ⊂ Winter Wonderland: Christmas Ballet Show in Limassol (197 м)',
    a: mk({ id: 'a', title: 'Winter Wonderland: Christmas Ballet Show in Limassol', address: 'Δημοτικό Θέατρο Πάνω Πολεμιδιών', lat: 34.7033014, lng: 32.9933302 }),
    b: mk({ id: 'b', title: 'Winter Wonderland', address: 'Pano Polemidia', lat: 34.7046059, lng: 32.9916242 }),
    want: 'match',
  },
  {
    name: 'ВЕРНАЯ: Klirou Atovrisi 2027 ⊂ Klirou Atovrisi 2027: горный беговой забег (57 м)',
    a: mk({ id: 'c', title: 'Klirou Atovrisi 2027', address: 'Klirou Village Square', lat: 35.0047, lng: 33.0441, start_date: '2027-03-21', start_time: '07:30:00' }),
    b: mk({ id: 'd', title: 'Klirou Atovrisi 2027: горный беговой забег', address: 'Koinotiko Symvoylio Kliroy, Клиру', lat: 35.0050, lng: 33.0445, start_date: '2027-03-21', start_time: '07:30:00' }),
    want: 'match',
  },
  {
    name: 'ЛОЖНАЯ: префикс есть, но места разные (2 км)',
    a: mk({ id: 'e', title: 'Boxing Day Pool Party', address: 'Limassol Marina', lat: 34.6790, lng: 33.0400 }),
    b: mk({ id: 'f', title: 'Boxing Day Pool Party at Amathus', address: 'Amathus Hotel', lat: 34.7100, lng: 33.1600 }),
    want: null,
  },
  {
    // Класс 12.10.2026: префикс «женский завтрак» ⊂ «Женский завтрак и рисование нейрографики»,
    // хвост без разделителя — другое событие; гейт места в тот раз тоже пропускал (адрес~pantai).
    name: 'ЛОЖНАЯ: префикс без разделителя (Женский завтрак ⊂ Женский завтрак и рисование нейрографики)',
    a: mk({ id: 'm', title: 'женский завтрак', city: 'Чангу, Bali', address: 'Jl. Pantai Batu Bolong, Canggu', start_date: '2026-10-12', start_time: '12:00:00', lat: -8.6451, lng: 115.1414 }),
    b: mk({ id: 'n', title: 'Женский завтрак и рисование нейрографики', city: 'Чангу, Bali', address: 'Jl. Pantai Berawa, Canggu', start_date: '2026-10-12', start_time: '12:00:00', lat: -8.6451, lng: 115.1414 }),
    want: null,
  },
  {
    name: 'ЛОЖНАЯ: короткий алиас с 1 значимым словом (Yoga ⊂ Yoga in the park)',
    a: mk({ id: 'g', title: 'Yoga', address: 'Molos Park', lat: 34.6800, lng: 33.0450, start_time: '08:00:00' }),
    b: mk({ id: 'h', title: 'Yoga in the park', address: 'Molos Park', lat: 34.6800, lng: 33.0450, start_time: '08:00:00' }),
    want: null,
  },
  {
    name: 'ЛОЖНАЯ: префикс есть, место то же, но время расходится на 4 часа',
    a: mk({ id: 'i', title: 'Shimza & Co: Limassol Carnival Edition', address: 'The Warehouse', lat: 34.6600, lng: 33.0200, start_date: '2027-03-14', start_time: '16:00:00' }),
    b: mk({ id: 'j', title: 'Shimza & Co', address: 'The Warehouse', lat: 34.6600, lng: 33.0200, start_date: '2027-03-14', start_time: '20:00:00' }),
    want: null,
  },
  {
    name: 'ЛОЖНАЯ: префикс есть, место то же, но другой день',
    a: mk({ id: 'k', title: 'Christmas Eve Gala', address: 'Rialto', lat: 34.6795, lng: 33.0458, start_date: '2026-12-24' }),
    b: mk({ id: 'l', title: 'Christmas Eve Gala: Grand Show', address: 'Rialto', lat: 34.6795, lng: 33.0458, start_date: '2026-12-25' }),
    want: null,
  },
];

let ok = 0, bad = 0;
for (const c of cases) {
  const r = liveDupeMatch(c.a, c.b);
  const pass = c.want === null ? r === null : r !== null;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${c.name} -> ${r === null ? 'НЕ склеено' : 'склеено: ' + r}`);
  pass ? ok++ : bad++;
}
// Прямая проверка хелпера: префикс находится только у настоящих пар.
const p1 = prefixName(cases[0].b, cases[0].a);
const p2 = prefixName(cases[3].a, cases[3].b);
console.log(`${p1 ? 'OK  ' : 'FAIL'} prefixName находит Winter Wonderland: ${p1}`);
console.log(`${p2 === null ? 'OK  ' : 'FAIL'} prefixName отклоняет Yoga: ${p2}`);
if (p1) ok++; else bad++;
if (p2 === null) ok++; else bad++;
console.log(`итог: ${ok}/${cases.length + 2}, провалов ${bad}`);
process.exit(bad ? 1 : 0);
