// Юнит: партнёрский промокод в описании законного вечера — не спам (кейс 85bc9712 EDEN NYE).
// Правило spam ловит призывы к действию (подпишись/переходи по ссылке), а не сам код скидки.
import { checkRules } from './moderation-rules.mjs';

const cases = [
  {
    name: 'EDEN NYE by RESONANCE — партнёрский промокод BALIFORUM (85bc9712)',
    ev: {
      title: 'EDEN NYE by RESONANCE — New Year’s Eve 2027',
      city: 'Чангу, Bali',
      address: 'Morabito Art Villa',
      lat: -8.6672, lng: 115.1405,
      start_date: '2026-12-31',
      description:
        'EDEN NYE by RESONANCE — новогоднее мероприятие в Morabito Art Villa на Бали. Гостей ждут DJ-сеты, ' +
        'электронная музыка, арт-инсталляции и световые шоу. Стоимость билетов: от 110 USDT. ' +
        'Билеты: https://t.me/rezonancbot?start=s-pry959 Используй промокод BALIFORUM, чтобы получить скидку 10% на билет и 5% на столы',
    },
    expect: (r) => !r.flags.includes('spam'),
  },
  {
    name: 'скидка N% в описании события — не спам',
    ev: {
      title: 'Йога-ретрит',
      city: 'Убуд, Bali',
      address: 'Jl. Raya Ubud',
      lat: -8.507, lng: 115.262,
      start_date: '2027-01-10',
      description: 'Утренняя практика на берегу. Для гостей отеля скидка 15% на вход.',
    },
    expect: (r) => !r.flags.includes('spam'),
  },
  {
    name: 'призыв «подпишись» — спам',
    ev: {
      title: 'Розыгрыш',
      city: 'Убуд, Bali',
      address: 'x',
      description: 'Подпишись на наш канал и получи приз!',
    },
    expect: (r) => r.flags.includes('spam'),
  },
  {
    name: '«переходи по ссылке» — спам',
    ev: {
      title: 'Акция',
      city: 'Нячанг',
      address: 'x',
      description: 'Переходи по ссылке и забирай скидку',
    },
    expect: (r) => r.flags.includes('spam'),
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
