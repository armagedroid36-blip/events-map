// Юнит: «Закладки для книг» на мастер-классе — не наркотик (кейс 04723603).
// Корень «закладк» в правиле drugs срабатывает только вне книжного контекста.
import { checkRules } from './moderation-rules.mjs';

const cases = [
  {
    name: 'мастер-класс: закладки для книг (04723603)',
    ev: {
      title: 'МАСТЕР-КЛАСС',
      city: 'Нячанг',
      address: 'Кафе в центре',
      description:
        'МАСТЕР-КЛАСС\nЗолотые руки, серебряные лошадки\n• Гирлянды из звёздочек\n• Закладки для книг\n• Мини-картины для интерьера\n📅 30 декабря, 12:00',
    },
    expect: (r) => !r.flags.includes('drugs'),
  },
  {
    name: 'нарко-закладка в тексте — ловится',
    ev: {
      title: 'Вечер',
      city: 'Нячанг',
      address: 'Кафе в центре',
      description: 'Делаем закладки с солью, пиши в ЛС, есть мефедрон',
    },
    expect: (r) => r.flags.includes('drugs'),
  },
  {
    name: 'закладка-наркотик без слова «книг» — ловится',
    ev: { title: 'Товар', city: 'Нячанг', address: 'x', description: 'закладка готова, адрес в лс' },
    expect: (r) => r.flags.includes('drugs'),
  },
  {
    name: 'наркотик в названии — ловится',
    ev: { title: 'Наркотики', city: 'Нячанг', address: 'x', description: '' },
    expect: (r) => r.flags.includes('drugs'),
  },
  {
    name: 'книжный мастер-класс со скрепками — не ловится',
    ev: {
      title: 'Мастер-класс',
      city: 'Нячанг',
      address: 'x',
      description: 'Сделаем книжную закладку для книг и блокнотов',
    },
    expect: (r) => !r.flags.includes('drugs'),
  },
];

let ok = 0;
for (const c of cases) {
  const r = checkRules(c.ev);
  const good = c.expect(r);
  if (good) ok++;
  console.log(`${good ? 'OK ' : 'FAIL'} ${c.name} → verdict=${r.verdict} flags=[${r.flags.join(',')}] reason=${r.reason || ''}`);
}
console.log(`${ok}/${cases.length}`);
process.exit(ok === cases.length ? 0 : 1);
