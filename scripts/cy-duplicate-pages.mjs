// Страницы Cyprus Now, которые дублируют УЖЕ собранное событие.
//
// Лента CN держит на одно событие две записи под разными слагами (греческий и
// английский, либо слаг вообще от другого события). Ни ключ `title|start_date`,
// ни множество `website` такую пару не ловят: слаги разные, у второй записи
// своя дата и своё название. Первая карточка уже на карте, и без этого списка
// сборщик на следующем прогоне вставит вторую — «одно событие, две карточки».
//
// Каждая запись: slug страницы-дубля (без домена) -> { keep, why }.
//   keep — ссылка на карточку-эталон, которая уже собрана и остаётся на карте;
//   why  — цитата/факт источника, доказывающий, что это одно и то же событие.
export const CN_DUPLICATE_SLUGS = new Map([
  [
    'official-nicosia-christmas-market-2026-2026-12-19',
    {
      keep: 'https://cyprusnow.app/event/limassol-christmas-show-festive-magic-at-st-george-havouzas-2026-12-12',
      why:
        'одно событие «Limassol Christmas Show / Η Μαγεία των Χριστουγέννων»: ' +
        'двор церкви Αγίου Γεωργίου Χαβούζα, Лимасол, 34.6941201,33.0150894, ' +
        '12–13 и 19–20.12.2026 (обе записи ленты дают ту же точку площадки до 7-го знака; ' +
        'в описаниях обеих — те же четыре дня; у дубля слаг и название от другой афиши)',
    },
  ],
  [
    // 1566: агрегатор переименовал русскую страницу PIAF! The Show (Лимасол 31.01.2027):
    // слаг «…в-лимасоле-2027-01-31» отдаёт 308 → англ. страницу …hymne-à-la-môme-live-in-cyprus-2027-01-29
    // (JSON-LD startDate 2027-01-31T19:00:00+02:00, venue Pattihio Municipal Theatre). Карточка-канон
    // fdc20f3c уже стоит на этой странице, копия 8b8bb883 архивируется.
    'спектакль-концерт-piaf-the-show-в-лимасоле-2027-01-31',
    {
      keep: 'https://cyprusnow.app/event/piaf-the-show-hymne-à-la-môme-live-in-cyprus-2027-01-29',
      why:
        'один спектакль PIAF! The Show (Hymne à la Môme) в Лимасоле 31.01.2027: старая русская страница ' +
        'отдаёт 308 на английскую, лента CN (?q=piaf) держит одну запись start_at 2027-01-31T17:00Z (=19:00 местного), ' +
        'venue Pattihio Municipal Theatre 34.6813906,33.0440049',
    },
  ],
  [
    // Агрегатор ПЕРЕНЁС вечер и переименовал страницу: старый слаг
    // `jepe-at-dusty-munky-2026-10-16` отдаёт 308 → эта страница. Событие уже
    // собрано через cyprus.bz (та же точка площадки Dusty Munky, 17.10 20:00),
    // поэтому CN-страница карточку не создаёт.
    'jepe-diynamic-eastern-standard-2026-10-17',
    {
      keep: 'https://cyprus.bz/ru/event/3480/jepe-diynamic-get-physical-2026',
      why:
        'один вечер Jepe в Dusty Munky (Лимасол): cyprus.bz /event/3480 даёт ту же точку ' +
        'площадки 34.6796979,33.0461632 и ту же дату 17.10.2026 20:00; лента CN держит ' +
        'на пятницу 16.10 другое событие зала (Lubimaya – ION), а старый слаг карточки ' +
        'этой же записи 308-редиректит на этот',
    },
  ],
  [
    // Тот же класс, найденный зондом редиректов: страница переименована
    // (`mochakk-at-mason-2026-10-17` → 308 → эта), событие и день те же —
    // карточка уже на карте, сборщик по новому URL создал бы вторую.
    'mochakk-calling-2026-10-17',
    {
      keep: 'https://cyprusnow.app/event/mochakk-calling-2026-10-17',
      why:
        'один вечер Mochakk в Mason Bar (Лимасол), 17.10.2026: старая страница карточки ' +
        'отдаёт 308 на эту, запись ленты та же одна (start_at 17.10T17:30Z, venue Mason Bar ' +
        '34.6732015,33.0429902, описание «GO LOCO presents Mochakk in Limassol»)',
    },
  ],
  [
    // Тот же класс, зонд редиректов 23.10.2026: страница карточки 247711b7
    // (`open-sports-festival-2026-corporate-sports-networking-in-limassol-2026-10-17`)
    // отдаёт 308 на каноническую страницу главного дня 24.10 — событие 17.10 прошло,
    // карточка ушла в архив, канонический день собран отдельной живой карточкой (4d56fe67).
    'open-sports-festival-2026-corporate-sports-networking-in-limassol-2026-10-17',
    {
      keep: 'https://cyprusnow.app/event/open-sports-festival-2026-24-10-2026-2026-10-24',
      why:
        'Open Sports Festival в Heritage Private School (Лимасол): старая страница 17.10 ' +
        '308-редиректит на страницу 24.10 (та уже собрана карточкой 4d56fe67), ' +
        'точка школы 34.7379547,32.9886421 та же; карточка 17.10 архивирована',
    },
  ],
  [
    // Класс «две записи ленты на один вечер, разные слаги» (25.10.2026): карточка
    // 19cb512b уже стоит на карте по канонической записи `...-in-nicosia-...`
    // (зал Eleftheria Indoor Arena, 35.14748,33.3119735, 19:30–21:30). Запись
    // `...-at-eleftheria-arena-...` — второй слаг того же вечера: JSON-LD самой
    // страницы даёт startDate 2026-11-10T19:30:00+02:00 и venue «Eleftheria Square»
    // (центровой фолбэк вместо зала), поэтому собранная по ней карточка 6f07b75c
    // печатала 17:30 и площадь — архивирована.
    'john-cleese-last-time-to-see-me-before-i-die-at-eleftheria-arena-2026-11-10',
    {
      keep: 'https://cyprusnow.app/event/john-cleese-last-time-to-see-me-before-i-die-in-nicosia-2026-11-10',
      why:
        'один вечер John Cleese 10.11.2026: запись ленты `...-in-nicosia-...` ' +
        'start_at 17:30Z = 19:30 местного, venue Tassos Papadopoulos – Eleftheria Indoor Arena ' +
        '(Engomi, 35.14748,33.3119735) — карточка 19cb512b active; у второго слага ' +
        'JSON-LD той же даты 19:30+02:00, но venue «Eleftheria Square» (фолбэк)',
    },
  ],
  [
    // Класс «две страницы bz на одно событие» (07.11.2026): 5-я Международная
    // книжная выставка Лимассола 20–22.11.2026 09:00 площадки Carob Mills
    // (Χαρουπόμυλος Λανίτη, 34.6722241,33.040837). Английская страница /event/3440
    // уже собрана карточкой 70d66ba6; русская /ru/event/3c2f — то же событие под
    // переводным названием, пин в 5 км от площадки (собранная по ней карточка
    // 04117c52 архивирована как дубль).
    '5i-diethnis-ekthesi-vivliou-lemesou-2026',
    {
      keep: 'https://cyprus.bz/event/3440/international-book-fair-2026',
      why:
        'одна 5-я Международная книжная выставка Лимассола: обе страницы bz дают ' +
        '20–22.11.2026 с 09:00 и площадку Carob Mills Cultural Centre (Лимасол); ' +
        'русская /ru/event/3c2f — перевод названия, пин 34.7100,33.0006 в 5 км от ' +
        'точки площадки канона 34.6722241,33.040837',
    },
  ],
  [
    // 1818: агрегатор переименовал страницу новогоднего вечера в Diamonds Showbar
    // (31.12.2026 19:00): старый слаг отдаёт 308 → /event/new-year-celebration-2026-12-31.
    'nye-at-diamonds-showbar-cabaret-countdown-in-ayia-napa-2026-12-31',
    {
      keep: 'https://cyprusnow.app/event/new-year-celebration-2026-12-31',
      why:
        'один вечер NYE в Diamonds Show Bar (31.12.2026 17:00Z = 19:00 местного, ' +
        'venue 35.0183977,34.0447004, билет ticketbox nye-at-diamonds 31-12-2026, ' +
        'card_summary «Scarlett Harlett from RuPaul\'s Drag Race joins the party»): ' +
        'старая страница отдаёт 308 на каноническую',
    },
  ],
  [
    // 1818: тот же класс — вечер в The Pig & Whistle (31.12.2026): старый слаг
    // …dj-marios-vouniotis… отдаёт 308 → /event/happy-new-year-2027-2026-12-31,
    // card_summary канона «…from Marios Vouniotis», venue 35.0538889,34.0097222.
    'new-year-s-eve-with-dj-marios-vouniotis-2026-12-31',
    {
      keep: 'https://cyprusnow.app/event/happy-new-year-2027-2026-12-31',
      why:
        'одна новогодняя ночь в The Pig & Whistle (район Фамагусты, 31.12.2026 19:30Z = 21:30, ' +
        'venue 35.0538889,34.0097222, DJ Marios Vouniotis в card_summary канона): ' +
        'старая страница отдаёт 308 на каноническую',
    },
  ],
  [
    // 1857: вторая CN-страница одного визита Paddington в Paradox Museum (30.12.2026 11:00)
    // под другим слагом «…brings-christmas-magic-to-paradox-2026-12-30». Канон — интервальная
    // страница 26.12→06.01 11:00 (Paradox Museum Limassol, 34.6852901,33.0332657).
    'paddington-brings-christmas-magic-to-paradox-2026-12-30',
    {
      keep: 'https://cyprusnow.app/event/paddington-christmas-meet-greet-at-paradox-museum-limassol-2026-12-26',
      why:
        'одно событие: встреча с Paddington в Paradox Museum Limassol, 11:00, 30.12 внутри ' +
        'живого канона-интервала 26.12–06.01 (канон 23235e6f); дата-карточки 26/27/29.12, 02–05.01 уже сняты ' +
        'как дубли (dot-1856/1857)',
    },
  ],
]);

// Принимает ссылку страницы или слаг, возвращает запись о дубле либо null.
export function cnDuplicateOf(pageUrlOrSlug) {
  const raw = String(pageUrlOrSlug || '').trim();
  if (!raw) return null;
  // Префикс языка (`/ru/`, `/en/`) — часть адресов cyprus.bz, а у bz в пути два
  // сегмента (`/event/<id>/<слаг>`): без среза префикса и без взятия ПОСЛЕДНЕГО
  // сегмента список дублей молча не срабатывал на bz-страницах.
  const rest = raw
    .replace(/^https?:\/\/[^/]+\/(?:ru\/|en\/)?event\//, '')
    .replace(/[?#].*$/, '');
  const parts = rest.split('/').filter(Boolean);
  const slug = parts.length ? parts[parts.length - 1] : '';
  return CN_DUPLICATE_SLUGS.get(slug) || null;
}
