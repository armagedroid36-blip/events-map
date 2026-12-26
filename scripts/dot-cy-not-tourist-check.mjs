// Юнит правила «не для туристов (Кипр)»: ложные подстрочные срабатывания описания.
// Запуск: node scripts/dot-cy-not-tourist-check.mjs
import { detectCyprusNotTourist } from './moderation-rules.mjs';

const ev = (title, description) => ({ country: 'cyprus', city: 'Лимасол, Кипр', title, title_ru: title, description, description_ru: description });
const descHit = (d) => detectCyprusNotTourist(ev('Тест', d)).desc;
const titleHit = (t) => detectCyprusNotTourist(ev(t, 'обычное описание события для проверки')).title;

const NEG = [
  ['κομμάτια (куски) — не партия', 'Ρεσιτάλ με κομμάτια από όπερες και μουσικούς'],
  ['community — местный беговой клуб', 'A community run along the coast; the local community is welcome'],
  ['business — общее слово', 'An event for business owners and startups showcase'],
  ['cbc — аббревиатура в тексте', 'Организатор — CBC group, винная дегустация'],
  ['конференция — публичное событие', 'Пройдёт конференция и выставка технологий для всех желающих'],
  ['δήμαρχος приглашает — организатор, не политика', 'Ο Δήμαρχος και τα μέλη του Δημοτικού Συμβουλίου σας προσκαλούν στον Αγιασμό των Υδάτων'],
  ['политика = курс в описании', 'Рассматриваются политика и прогнозы для кипрской экономики'],
  // APHRODITE21@POLIS (58b53f4f): «Verified through the Deputy Ministry of Tourism's official runners' guide»
  ['Deputy Ministry of Tourism — ведомство, не политика', 'Status: Verified through the Deputy Ministry of Tourism’s official runners\' guide.'],
  // EXAPOLIS RUN (abc048fc): «шесть общин объединяются для проведения забега»
  ['общины = деревни, не общинное собрание', 'Six communities: шесть общин объединяют свои силы для Exapolis Run, дистанция 27,2 км'],
  // водоосвящение (59567306): приглашение мэрии в описании
  ['мэр/муниципальный совет приглашают — организатор', 'Мэр, заместитель мэра и остальные члены Муниципального совета Strovolos приглашают на водоосвящение'],
  // 59567306 (description_en): «The Mayor … the Members of the Municipal Council of Strovolos invite you»
  ['The Mayor / Municipal Council приглашают (EN) — организатор', 'The Mayor, the Deputy Mayor and the other Members of the Municipal Council of Strovolos invite you to the Blessing of the Waters'],
  // 80b7c0b5 (ретроавтобус по деревням): «у здания общинного совета» — примета места сбора, не политика
  ['общинный совет = место сбора (описание)', 'Место сбора — у здания общинного совета, площадь Sofokli Poyiatzi, 1. Рейс 12:30–14:00.'],
];
const POS_DESC = [
  ['βουλευτές в описании', 'Στην εκδήλωση θα μιλήσουν βουλευτές του τόπου'],
  ['εκλογές в описании', 'Εκλογές θα πραγματοποιηθούν εντός της αίθουσας με ψηφοφορία' ,
  ],
  ['выборы (RU) в описании', 'В программе — встреча с депутатом и обсуждение выборов'],
  // контроль: «deputy minister» по-прежнему считается политикой
  ['deputy minister в описании', 'Ο Deputy Minister of Tourism θα μιλήσει στην τελετή έναρξης'],
];
const POS_TITLE = [
  ['партия (RU) в названии', 'Встреча партии «Зелёные»'],
  ['elections (EN) в названии', 'Local elections night'],
  ['δήμαρχος в названии', 'Ανοιχτή συζήτηση με τον Δήμαρχο Λεμεσού'],
  ['политика (RU) в названии', 'Политика и общество: открытая встреча'],
  ['mayor в названии — политическая встреча', 'Встреча с mayor города: открытый диалог'],
  // контроль: в НАЗВАНИИ «общинный совет» правило по-прежнему ловит
  ['заседание общинного совета (название)', 'Заседание общинного совета деревни'],
];

let fail = 0;
for (const [name, text] of NEG) {
  // деловые слова в НАЗВАНИИ правило ловить вправе — проверяем только описание
  const h = descHit(text);
  const ok = !h;
  console.log((ok ? 'ok   ' : 'FAIL ') + 'ложное: ' + name + (h ? ' → ' + h.match : ''));
  if (!ok) fail++;
}
for (const [name, text] of POS_DESC) {
  const h = descHit(text);
  console.log((h ? 'ok   ' : 'FAIL ') + 'верное(desc): ' + name + (h ? ' → ' + h.match : ''));
  if (!h) fail++;
}
for (const [name, text] of POS_TITLE) {
  const h = titleHit(text);
  console.log((h ? 'ok   ' : 'FAIL ') + 'верное(title): ' + name + (h ? ' → ' + h.match : ''));
  if (!h) fail++;
}
// партийные формы греческого по-прежнему ловятся (не ослепли)
const g = detectCyprusNotTourist(ev('Τεστ', 'Συνάντηση με τα κόμματα της αντιπολίτευσης, κομματική σύσκεψη'));
console.log(g.desc ? 'ok    верное(греч. партия): ' + g.desc.match : 'FAIL  греческое κόμματα/κομματική не ловится');
if (!g.desc) fail++;

const total = NEG.length + POS_DESC.length + POS_TITLE.length + 1;
console.log(fail ? `ПРОВАЛ: ${fail} из ${total}` : `ВСЕ ОК: ${total}/${total}`);
process.exit(fail ? 1 : 0);
