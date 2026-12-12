// Юнит 1460: endDate в JSON-LD события не должен быть РАНЬШЕ startDate.
// Повод: у 6 из 14 живых Event-узлов на проде endDate шёл «голой» датой
// (2027-01-24 = 00:00), а startDate — со временем (20:30), т.е. конец раньше
// начала. Google такой endDate считает противоречивым и rich-результат не даёт.
// Старый код: `const endDateIso = multiDay ? endDateRaw : ed || sd`.
import assert from 'node:assert/strict';
import { eventJsonLd } from './seo-prerender.mjs';

let ok = 0, fail = 0;
function check(name, fn) {
  try { fn(); ok++; console.log('ok   ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' — ' + e.message); }
}

function eventNode(ev, mode = 'active') {
  const ld = eventJsonLd(ev, 'https://mypins.site/event/x/', 'ru', null, mode);
  const nodes = (ld && ld['@graph']) || [ld];
  return nodes.find((n) => n && n['@type'] === 'Event');
}
const base = {
  id: 'x', title: 'Тестовое событие', title_ru: 'Тестовое событие',
  city: 'Никосия, Кипр', address: 'Rialto', lat: 35.17, lng: 33.36,
  start_date: '2026-12-19', start_time: '20:30:00', description: 'Текст',
};

// 1. нет end_time → конец дня, а не 00:00
check('нет end_time → endDate = конец дня', () => {
  const n = eventNode({ ...base });
  assert.equal(n.endDate, '2026-12-19T23:59:59+02:00');
});

// 2. end_time известен → конец вхождения с временем
check('end_time 22:30 → endDate с временем', () => {
  const n = eventNode({ ...base, end_time: '22:30:00' });
  assert.equal(n.endDate, '2026-12-19T22:30:00+02:00');
});

// 3. многодневное разовое → последний день (дата), как и было
check('многодневное → endDate = end_date', () => {
  const n = eventNode({ ...base, end_date: '2026-12-21' });
  assert.equal(n.endDate, '2026-12-21');
});

// 4. без start_time → дата без времени (00:00 не противоречит)
check('без start_time → endDate = дата', () => {
  const n = eventNode({ ...base, start_time: null });
  assert.equal(n.endDate, '2026-12-19');
});

// 5. end_time 23:59 (значение из лент) → конец дня, но НЕ раньше начала
check('end_time 23:59 → endDate 23:59 не раньше начала', () => {
  const n = eventNode({ ...base, end_time: '23:59:00' });
  assert.equal(n.endDate, '2026-12-19T23:59:00+02:00');
  assert.ok(Date.parse(n.endDate) > Date.parse(n.startDate));
});

// 6. прошедшее событие → endDate не выводится вовсе
check('прошедшее → нет endDate', () => {
  const n = eventNode({ ...base, start_date: '2026-11-01', end_date: null });
  assert.equal(n.endDate, undefined);
});

// 7. CONTROL: у всех вариантов endDate НЕ раньше startDate
check('CONTROL: endDate >= startDate во всех кейсах', () => {
  const evs = [
    { ...base },
    { ...base, end_time: '22:30:00' },
    { ...base, end_date: '2026-12-21' },
    { ...base, start_time: null },
    { ...base, end_time: '23:59:00' },
    { ...base, start_time: '22:00:00', end_time: '04:00:00' },
  ];
  for (const ev of evs) {
    const n = eventNode(ev);
    if (!n.endDate) continue;
    const s = Date.parse(n.startDate);
    const e = Date.parse(n.endDate);
    assert.ok(!Number.isNaN(e), 'endDate не парсится: ' + n.endDate);
    assert.ok(e >= s, `endDate ${n.endDate} раньше startDate ${n.startDate}`);
  }
});

// 8. Ночной концерт 22:00→04:00: конец на следующий день
check('ночной 22:00→04:00 → endDate на следующий день', () => {
  const n = eventNode({ ...base, start_time: '22:00:00', end_time: '04:00:00' });
  assert.equal(n.endDate, '2026-12-20T04:00:00+02:00');
});

// 9. Контроль чувствительности: старый код дал бы 00:00 (дата без времени)
check('CONTROL: голая дата меньше startDate со временем', () => {
  assert.ok(Date.parse('2026-12-19') < Date.parse('2026-12-19T20:30:00'));
});

console.log(`\nИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
