// Юнит «пустое описание ленты CN, но card_summary несёт реальный текст» (класс 29.12.2026):
// у записи pick-up-at-old-vinegar-factory description/excerpt пустые, card_summary —
// «Raif and Faris Hashash spin house and tech house off vinyl.», а cnFactsDescription
// знала только 4 полки ⇒ описание пустое ⇒ LLM-судья ставил unclear.
import { cnSummaryText, cnFactsDescription } from './collect-cyprus.mjs';

let fail = 0;
const check = (name, got, want) => {
  if (got !== want) {
    fail++;
    console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};

// 1. реальный текст card_summary используется
check(
  'real summary',
  cnSummaryText({ card_summary: 'Raif and Faris Hashash spin house and tech house off vinyl.' }, 'Pick Up at Old Vinegar Factory'),
  'Raif and Faris Hashash spin house and tech house off vinyl.',
);
// 2. пустой/короткий summary — не описание
check('empty', cnSummaryText({ card_summary: null }, 'X'), '');
check('short', cnSummaryText({ card_summary: 'Buy tickets' }, 'X'), '');
// 3. summary = обрезка/повтор заголовка — не описание
check(
  'repeat of title',
  cnSummaryText({ card_summary: 'Pick Up at Old Vinegar Factory — the first Pick Up session' }, 'Pick Up at Old Vinegar Factory — the first Pick Up session'),
  '',
);
check(
  'title starts with summary',
  cnSummaryText({ card_summary: 'Pick Up at Old Vinegar Factory' }, 'Pick Up at Old Vinegar Factory, Limassol'),
  '',
);
// 4. полки музыки/клубных вечеров дают фактическое описание
check(
  'house shelf',
  cnFactsDescription({ taxonomy_shelves: ['music/house', 'nightlife/club-nights'], is_free: false }),
  'Музыкальный вечер (house / tech-house).',
);
check('no facts', cnFactsDescription({ taxonomy_shelves: ['unknown/shelf'], is_free: false }), '');

console.log(fail === 0 ? `OK ${7 - fail}/7` : `ПРОВАЛОВ ${fail}`);
process.exit(fail ? 1 : 0);
