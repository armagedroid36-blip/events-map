#!/usr/bin/env bash
# Разблокировка после аварии квоты Supabase (402 exceed_egress_quota).
# Запуск: bash ~/AppData/Local/hermes/dots/events/unblock.sh
# Делает только одно: если база отвечает 200 — поднимает сбор и пересборку прод-снапшота.
set -u
cd "$HOME/projects/events-map" || exit 1
set -a; . ./.env 2>/dev/null; set +a

code=$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $SUPABASE_SERVICE_ROLE" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE" \
  "${VITE_SUPABASE_URL}/rest/v1/events?select=id&limit=1")
echo "REST=$code"
[ "$code" = "200" ] || { echo "БЛОК ДЕРЖИТСЯ — ничего не запускаю"; exit 0; }

# --- сначала снимаем уже подтверждённые дефекты данных: иначе следующий сбор вернёт их снова ---
DOTS="$HOME/AppData/Local/hermes/dots/events"
# node.exe/python.exe не понимают MSYS-пути (/c/...) — для них нужен native вид (C:/...)
DOTS_NATIVE=$(cygpath -m "$DOTS" 2>/dev/null || echo "C:/Users/armag/AppData/Local/hermes/dots/events")
REPO_NATIVE=$(cygpath -m "$HOME/projects/events-map" 2>/dev/null || echo "C:/Users/armag/projects/events-map")
if [ -f "$DOTS/dupes-822-apply.mjs" ]; then
  echo "--- снятие подтверждённых дублей (dupes-822-apply.mjs)"
  APPLY=1 node "$DOTS_NATIVE/dupes-822-apply.mjs" || echo "дубли: скрипт вернул ошибку, смотри вывод выше"
fi
if [ -f "$DOTS/pins-826-apply.mjs" ]; then
  echo "--- ремонт пинов (pins-826-apply.mjs)"
  APPLY=1 node "$DOTS_NATIVE/pins-826-apply.mjs" || echo "пины: скрипт вернул ошибку, смотри вывод выше"
fi
# 835: однодневные карточки с end_time РАНЬШЕ start_time (время второго сеанса в конце дня) -> end_time = null
if [ -f "$HOME/projects/events-map/dots/events/endtime-835-apply.mjs" ]; then
  echo "--- интервалы end_time < start_time (endtime-835-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/endtime-835-apply.mjs" || echo "интервалы: скрипт вернул ошибку, смотри вывод выше"
fi
# 840: окно серии с чужим end_time (Official Nicosia Christmas Market 28-29.11: 18:00 -> 20:00 по ленте CN)
if [ -f "$HOME/projects/events-map/dots/events/endtime-840-apply.mjs" ]; then
  echo "--- конец окна серии (endtime-840-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/endtime-840-apply.mjs" || echo "окно серии: скрипт вернул ошибку, смотри вывод выше"
fi
# 842: мюзикл «Οικογένεια Άνταμς» — у карточки Паттихо end_date = конец ГАСТРОЛИ (07.02), у карточки Никосии start_date = день Лимасола
if [ -f "$HOME/projects/events-map/dots/events/serie-addams-842-apply.mjs" ]; then
  echo "--- окно гастроли Аддамсов (serie-addams-842-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/serie-addams-842-apply.mjs" || echo "аддамсы: скрипт вернул ошибку, смотри вывод выше"
fi
# 843: карточки-АГРЕГАТЫ всего прогона при живых карточках окон (39 Steps, Большая книга, Фрост/Никсон)
if [ -f "$HOME/projects/events-map/dots/events/aggregate-run-843-apply.mjs" ]; then
  echo "--- агрегаты прогонов (aggregate-run-843-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/aggregate-run-843-apply.mjs" || echo "агрегаты: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/monday-850-apply.mjs" ]; then
  echo "--- A Monday to Die For: окно серии вместо интервала (monday-850-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/monday-850-apply.mjs" || echo "monday: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/memory-run-849-apply.mjs" ]; then
  echo "--- мастерские памяти: агрегат-интервал (memory-run-849-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/memory-run-849-apply.mjs" || echo "мастерские: скрипт вернул ошибку, смотри вывод выше"
fi

# 856: карточка в чужом городе (Tiramisu Bake-Off: Никосия -> Лимасол по арбитру CN + Nominatim)
if [ -f "$HOME/projects/events-map/dots/events/cardcity-856-apply.mjs" ]; then
  echo "--- карточка в чужом городе (cardcity-856-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/cardcity-856-apply.mjs" || echo "город: скрипт вернул ошибку, смотри вывод выше"
fi

# 857: агрегат гастрольного тура печатает окно тура как интервал (Спартак 27.11 Никосия, 28.11 Лимасол держит c2c6244e)
if [ -f "$HOME/projects/events-map/dots/events/tour-enddate-857-apply.mjs" ]; then
  echo "--- окно тура в интервале карточки (tour-enddate-857-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/tour-enddate-857-apply.mjs" || echo "тур: скрипт вернул ошибку, смотри вывод выше"
fi

# 858: третий показ тура «Спартак» стоит на городском фолбэке CN при известной площадке (Pattihio)
if [ -f "$HOME/projects/events-map/dots/events/spartacus30-pin-858-apply.mjs" ]; then
  echo "--- пин на городском фолбэке (spartacus30-pin-858-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/spartacus30-pin-858-apply.mjs" || echo "пин Спартака: скрипт вернул ошибку, смотри вывод выше"
fi

# 859: тур «Щелкунчик» — в end_time однодневной карточки попало время чужого показа / заглушка 23:59
if [ -f "$HOME/projects/events-map/dots/events/nutcracker-859-apply.mjs" ]; then
  echo "--- end_time тура Щелкунчик (nutcracker-859-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/nutcracker-859-apply.mjs" || echo "Щелкунчик: скрипт вернул ошибку, смотри вывод выше"
fi

# 13. Окно гастроли в карточке Mr and Mrs Bubble (866)
if [ -f "$HOME/projects/events-map/dots/events/bubble-866-apply.mjs" ]; then
  echo "--- окно гастроли Bubble (bubble-866-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/bubble-866-apply.mjs" || echo "Bubble: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/pinfix-873-apply.mjs" ]; then
  echo "--- пин площадки: Ktima Camelot / Ella Jazz Bar (pinfix-873-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/pinfix-873-apply.mjs" || echo "пинфикс-873: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/satiriko-pin-874-apply.mjs" ]; then
  echo "--- пин Сатирико (satiriko-pin-874-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/satiriko-pin-874-apply.mjs" || echo "Сатирико: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/ammo-876-apply.mjs" ]; then
  echo "--- пин Ammochostos Cultural Centre, Дериния (ammo-876-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/ammo-876-apply.mjs" || echo "Аммохостос: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/cy-addr-884-apply.mjs" ]; then
  echo "--- адрес-заглушка «Cyprus, Cyprus» (cy-addr-884-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/cy-addr-884-apply.mjs" || echo "адрес-заглушка: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/endtime-899-apply.mjs" ]; then
  echo "--- end_time раньше start_time (endtime-899-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/endtime-899-apply.mjs" || echo "end_time-899: скрипт вернул ошибку, смотри вывод выше"
fi

if [ -f "$HOME/projects/events-map/dots/events/currency-901-apply.mjs" ]; then
  echo "--- регистр кода валюты 'IDR'/'USD'/'VND' -> нижний (currency-901-apply.mjs)"
  APPLY=1 node "$REPO_NATIVE/dots/events/currency-901-apply.mjs" || echo "currency-901: скрипт вернул ошибку, смотри вывод выше"
fi

# --- очередь 1362-1378 (дефекты, подтверждённые DRY на снимке 08.12) ---
# 1362: фото живых bz-карточек без фото (14 из 28; заглушка og-default отклоняется скриптом)
if [ -f "$REPO_NATIVE/scripts/dot-1362-bz-photo-backfill.mjs" ]; then
  echo "--- фото bz-карточек (dot-1362-bz-photo-backfill.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1362-bz-photo-backfill.mjs" || echo "фото bz: скрипт вернул ошибку, смотри вывод выше"
fi
# 1368: фото t.me-карточек без фото (самовосстанавливающий бэкфилл, 6 карточек)
if [ -f "$REPO_NATIVE/scripts/tg-photo-backfill.mjs" ]; then
  echo "--- фото TG-карточек (tg-photo-backfill.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/tg-photo-backfill.mjs" || echo "фото TG: скрипт вернул ошибку, смотри вывод выше"
fi
# 1374: description_ru из EN-описания (7 карточек, переводит не скрипт — берёт готовые переводы из карты)
if [ -f "$REPO_NATIVE/scripts/dot-1374-desc-ru-backfill.mjs" ]; then
  echo "--- description_ru бэкфилл (dot-1374-desc-ru-backfill.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1374-desc-ru-backfill.mjs" || echo "описания 1374: скрипт вернул ошибку, смотри вывод выше"
fi
# 1371: ссылка карточки на главную вместо страницы события (3 цели)
if [ -f "$REPO_NATIVE/scripts/dot-1371-website-fix.mjs" ]; then
  echo "--- ссылки на главную (dot-1371-website-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1371-website-fix.mjs" || echo "website 1371: скрипт вернул ошибку, смотри вывод выше"
fi
# 1378: пин JinCo с центроида Никосии на площадку (1 карточка)
if [ -f "$REPO_NATIVE/scripts/dot-1378-jinco-pin-fix.mjs" ]; then
  echo "--- пин JinCo (dot-1378-jinco-pin-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1378-jinco-pin-fix.mjs" || echo "пин JinCo: скрипт вернул ошибку, смотри вывод выше"
fi

# 1392: 9 живых карточек-тупиков без website → страница записи Cyprus Now (попарно дата+площадка)
if [ -f "$REPO_NATIVE/scripts/dot-1392-website-backfill.mjs" ]; then
  echo "--- ссылки карточек-тупиков (dot-1392-website-backfill.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1392-website-backfill.mjs" || echo "website 1392: скрипт вернул ошибку, смотри вывод выше"
fi

# 1402: живая карточка на СНЯТУЮ страницу источника (megatix 404 → канонический слаг)
if [ -f "$REPO_NATIVE/scripts/dot-1402-megatix-dead-url-fix.mjs" ]; then
  echo "--- мёртвая ссылка megatix (dot-1402-megatix-dead-url-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1402-megatix-dead-url-fix.mjs" || echo "dead-url 1402: скрипт вернул ошибку, смотри вывод выше"
fi

# 1336: пин на центровой константе Лимассола, а площадка — в деревне из описания (4 карточки, 8–12 км)
if [ -f "$REPO_NATIVE/scripts/dot-1336-fix-village-pins.mjs" ]; then
  echo "--- пины деревень из описания (dot-1336-fix-village-pins.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1336-fix-village-pins.mjs" || echo "деревни 1336: скрипт вернул ошибку, смотри вывод выше"
fi

# 1342: пин карточки Megatix на центре Семиньяка, адрес называет Desa Potato Head (1 карточка, 1.6 км)
if [ -f "$REPO_NATIVE/scripts/dot-1342-megatix-potato-pin-fix.mjs" ]; then
  echo "--- пин Potato Head (dot-1342-megatix-potato-pin-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1342-megatix-potato-pin-fix.mjs" || echo "пин 1342: скрипт вернул ошибку, смотри вывод выше"
fi

# 1412: регулярка-призрак — серия закончилась (end_date в прошлом, даты источника прошли),
#        а фронт по seriesHorizon() держит её «предстоящей» до +90 дней (2 карточки)
if [ -f "$REPO_NATIVE/scripts/dot-1412-ghost-recurrence-archive.mjs" ]; then
  echo "--- регулярки-призраки (dot-1412-ghost-recurrence-archive.mjs)"
  SNAPSHOT="$LOCALAPPDATA/Temp/dot1412-full.json" APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1412-ghost-recurrence-archive.mjs" || echo "призраки 1412: скрипт вернул ошибку, смотри вывод выше"
fi

# 1474: настоящий дубль двух источников — «Christmas Village in Ayia Napa Marina»
#       (CN 018d7128 ↔ bz 89c55c3a, одна точка, старт 28.11; арбитр CN: 28.11–06.01)
if [ -f "$REPO_NATIVE/scripts/dot-1474-marina-dupe-fix.mjs" ]; then
  echo "--- дубль марины Айя-Напы (dot-1474-marina-dupe-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1474-marina-dupe-fix.mjs" || echo "дубль 1474: скрипт вернул ошибку, смотри вывод выше"
fi

# 1475: ночной конец без end_date — единственная живая карточка, где 23:00→04:00
#       переходит на следующее утро (конец 27.12, а не «эта же дата 23:59»)
if [ -f "$REPO_NATIVE/scripts/dot-1475-overnight-enddate-fix.mjs" ]; then
  echo "--- ночной конец без end_date (dot-1475-overnight-enddate-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1475-overnight-enddate-fix.mjs" || echo "ночной конец 1475: скрипт вернул ошибку, смотри вывод выше"
fi

# 1512: пин на центровой константе города, а событие — в деревне из названия/адреса
#       (Kantou, Episkopi, Kolossi x2, Lofou — Лимасол; Oroklini — Ларнака). Арбитр Nominatim.
if [ -f "$REPO_NATIVE/scripts/dot-1512-village-pin-fix.mjs" ]; then
  echo "--- пины деревень с центра города (dot-1512-village-pin-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1512-village-pin-fix.mjs" || echo "пины деревень 1512: скрипт вернул ошибку, смотри вывод выше"
fi

# 1557: агрегат гастрольного тура «Χίλια Χέρια / A Thousand Hands» — Пафос 15.01 20:30,
#       карточка-сводка (4 города, пин-центроид) в архив как duplicate. Арбитр: программа тура CN.
if [ -f "$REPO_NATIVE/scripts/dot-1557-tour-thousand-hands-fix.mjs" ]; then
  echo "--- тур «Тысяча рук» (dot-1557-tour-thousand-hands-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1557-tour-thousand-hands-fix.mjs" || echo "тур 1557: скрипт вернул ошибку, смотри вывод выше"
fi

# 1558: «Games In Cyprus: Евролига с Maccabi» d2fb6776 — серия двух матчей сведена в 33-дневный
#       интервал 12.11→15.12 21:05 => матч 15.12 20:55 (CN: sc=2, sf 12.11T19:05Z, sl 15.12T18:55Z).
if [ -f "$REPO_NATIVE/scripts/dot-1558-euroleague-span-fix.mjs" ]; then
  echo "--- Евролига Maccabi (dot-1558-euroleague-span-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1558-euroleague-span-fix.mjs" || echo "Евролига 1558: скрипт вернул ошибку, смотри вывод выше"
fi

# 1562: NYE Desa Potato Head одной записью ленты Балифорума на трёх слагах — живая копия
#       d38c9595 (30.12 18:00) снимается как duplicate к канону de27138f (31.12 16:00).
if [ -f "$REPO_NATIVE/scripts/dot-1562-nye-twin-fix.mjs" ]; then
  echo "--- NYE-двойник Desa Potato Head (dot-1562-nye-twin-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1562-nye-twin-fix.mjs" || echo "NYE-двойник 1562: скрипт вернул ошибку, смотри вывод выше"
fi

# 1566: PIAF! The Show (Лимасол 31.01.2027) — копия 8b8bb883 (старый слаг в 308, адрес «Лимасол, Кипр»)
#       снимается как duplicate к канону fdc20f3c; канону время 18:00–22:00 → 19:00 (JSON-LD страницы).
if [ -f "$REPO_NATIVE/scripts/dot-1566-piaf-dupe-fix.mjs" ]; then
  echo "--- PIAF! The Show дубль (dot-1566-piaf-dupe-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1566-piaf-dupe-fix.mjs" || echo "PIAF 1566: скрипт вернул ошибку, смотри вывод выше"
fi

# 1572: EpiDrasi Christmas Village (Эпископи) — карточка 0f350d28 печатала только открытие 18.12 18:00–21:00,
#       источник (CN ?q=epidrasi, одна запись) даёт 3 дня 18–20.12 18:00–22:00; website → канон-страница.
if [ -f "$REPO_NATIVE/scripts/dot-1572-epidrasi-3day-fix.mjs" ]; then
  echo "--- EpiDrasi 3 дня (dot-1572-epidrasi-3day-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1572-epidrasi-3day-fix.mjs" || echo "EpiDrasi 1572: скрипт вернул ошибку, смотри вывод выше"
fi

# 1578: 20 живых кипрских карточек без website; у 8 есть СВОЯ запись ленты Cyprus Now
#       (та же дата/время/площадка) ⇒ website = https://cyprusnow.app/event/<slug>.
if [ -f "$REPO_NATIVE/scripts/dot-1578-cy-noweb-site-fix.mjs" ]; then
  echo "--- кипрские карточки без ссылки (dot-1578-cy-noweb-site-fix.mjs)"
  APPLY=1 node --env-file=.env "$REPO_NATIVE/scripts/dot-1578-cy-noweb-site-fix.mjs" || echo "сайты 1578: скрипт вернул ошибку, смотри вывод выше"
fi

PAT=$(printf "protocol=https\nhost=github.com\n\n" | git credential fill | grep '^password=' | cut -d= -f2-)
api="https://api.github.com/repos/armagedroid36-blip/events-map"
for wf in collect-events.yml rebuild-pages.yml; do
  out=$(curl -s -o "$LOCALAPPDATA/Temp/dispatch_$wf" -w '%{http_code}' -X POST \
    -H "Authorization: Bearer $PAT" -H "Accept: application/vnd.github+json" \
    "$api/actions/workflows/$wf/dispatches" -d '{"ref":"main"}')
  echo "dispatch $wf -> $out"
done
sleep 20
curl -s -H "Authorization: Bearer $PAT" "$api/actions/runs?per_page=4" | python -c "
import sys,json
for r in json.load(sys.stdin)['workflow_runs']:
    print(r['id'], r['name'], r['event'], r['status'], r['created_at'])
"

# --- миграция, без которой квота сгорит снова: RPC list_active_event_cards (+ description) ---
# DDL идёт только через Management API с PAT sbp_; токен берём из окружения, в файл не пишем.
ref=$(echo "${VITE_SUPABASE_URL}" | sed -E 's|https://([a-z0-9]+)\.supabase\.co.*|\1|')
sql_file="$REPO_NATIVE/supabase/migrations/20261109_list_active_event_cards_description.sql"
if [ -n "${SUPABASE_MGMT_TOKEN:-}" ]; then
  body=$(python -c "import json,sys;print(json.dumps({'query':open(sys.argv[1],encoding='utf-8').read()}))" "$sql_file")
  mc=$(curl -s -o "$LOCALAPPDATA/Temp/mgmt_query.json" -w '%{http_code}' -X POST \
    -H "Authorization: Bearer ${SUPABASE_MGMT_TOKEN}" -H "Content-Type: application/json" \
    "https://api.supabase.com/v1/projects/$ref/database/query" --data-binary "$body")
  echo "миграция description -> $mc"
  [ "$mc" = "201" ] || { echo "миграция не применилась, смотри $LOCALAPPDATA/Temp/mgmt_query.json"; }
else
  echo "миграция description ПРОПУЩЕНА: нет SUPABASE_MGMT_TOKEN (нужен свежий sbp_)"
fi
