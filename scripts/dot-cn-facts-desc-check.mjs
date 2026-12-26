// Юнит: описание-факты из таксономии Cyprus Now (cnFactsDescription).
// Класс: 13 карточек-выставок слота 16:30Z 26.12.2026 стояли в очереди moderation
// с вердиктом unclear, потому что описание ленты пустое и судья не понимал, что за событие.
import assert from 'node:assert';
process.env.DRY_RUN = '1';
const { cnFactsDescription } = await import('./collect-cyprus.mjs');

// реальные записи ленты (сняты 26.12.2026)
const lost = { taxonomy_shelves: ['culture/exhibitions'], parent_schedule: 'Mo-Fr 10:00-18:00', is_free: false };
const ds = { taxonomy_shelves: ['culture/exhibitions'], parent_schedule: 'We-Fr 15:00-19:00; Sa 10:00-13:00', is_free: false };
const calliope = { taxonomy_shelves: ['culture/exhibitions'], opening_schedule: 'Sa,Su 16:00-21:00; Dec 26,27 off', is_free: true };

let ok = 0, fail = 0;
function t(name, fn) { try { fn(); ok++; } catch (e) { fail++; console.log('FAIL', name, e.message); } }

t('lost: выставка + часы', () => {
  const d = cnFactsDescription(lost);
  assert.strictEqual(d, 'Выставка. Часы работы: Mo-Fr 10:00-18:00.');
});
t('ds: часы с двумя интервалами', () => {
  assert.strictEqual(cnFactsDescription(ds), 'Выставка. Часы работы: We-Fr 15:00-19:00; Sa 10:00-13:00.');
});
t('calliope: opening_schedule + вход свободный', () => {
  const d = cnFactsDescription(calliope);
  assert.match(d, /^Выставка\. Часы работы: Sa,Su 16:00-21:00/);
  assert.match(d, /Вход свободный\.$/);
});
t('неизвестный раздел + нет часов → пусто (не выдумываем)', () => {
  assert.strictEqual(cnFactsDescription({ taxonomy_shelves: ['sport/football'] }), '');
  assert.strictEqual(cnFactsDescription({}), '');
  assert.strictEqual(cnFactsDescription(null), '');
});
t('нет is_free → строки про вход нет', () => {
  assert.ok(!cnFactsDescription(lost).includes('Вход'));
});

console.log(`cnFactsDescription: ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
