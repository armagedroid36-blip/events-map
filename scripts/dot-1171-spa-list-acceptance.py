#!/usr/bin/env python3
"""Приёмка витрины SPA через raw CDP (headless Edge) без Puppeteer.

Проверяет, что в ленте событий прода НЕТ завершённых событий (фикс beta 1.46,
isFinishedEvent): снимает элементы списка из DOM через CDP и сверяет их с
прод-снимком data/events.json.

Запуск:
  1) Edge в фоне:
     msedge.exe --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader \
       --remote-debugging-port=9242 --window-size=390,844 \
       --user-data-dir=%LOCALAPPDATA%/Temp/edge_dot1171b https://mypins.site/
  2) CDP_PORT=9242 python scripts/dot-1171-spa-list-acceptance.py

Питфолы (проверено 30.11.2026):
- `--dump-dom` у headless Edge здесь отдаёт 0 байт — нужен CDP.
- Главная прода — лендинг: SPA поднимается ТОЛЬКО после клика «Открыть карту»,
  иначе в DOM 8 элементов статического SEO-блока и 0 canvas.
- Без WebGL (`--disable-gpu`) карта не инициализируется (canvas 0) — для маркеров
  запускать с --use-angle=swiftshader.
- Сверка по названию даёт ложные «завершённые»: у одного события бывает несколько
  карточек (серия по датам, разные города). Признак дефекта — совпадение И
  названия, И даты начала из строки списка; «все карточки названия завершены» —
  недостаточно (у Лимасола и Никосии разные карточки одного спектакля).
"""
import asyncio
import json
import os
import re
import sys
import unicodedata
import urllib.request

import websockets

PORT = int(os.environ.get('CDP_PORT', '9242'))
TODAY = os.environ.get('TODAY', '2026-11-30')
SITE = 'https://mypins.site/'
SNAP = 'https://mypins.site/data/events.json'


def norm(s):
    s = unicodedata.normalize('NFKC', (s or '').lower())
    return re.sub(r'[^a-zа-яё0-9]+', ' ', s).strip()


def last_day(c):
    return c.get('end_date') or c.get('start_date')


def finished(c):
    return not c.get('recurrence') and bool(last_day(c)) and last_day(c) < TODAY


async def collect_list():
    tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json', timeout=10))
    page = [t for t in tabs if t.get('type') == 'page' and 'mypins.site' in t.get('url', '')][0]
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2 ** 26) as ws:
        seq = 0

        async def send(method, params):
            nonlocal seq
            seq += 1
            await ws.send(json.dumps({"id": seq, "method": method, "params": params}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=25))
                if msg.get('id') == seq:
                    return msg

        async def ev(expr):
            r = await send("Runtime.evaluate", {"expression": expr, "returnByValue": True})
            res = r.get('result', {})
            if 'exceptionDetails' in res:
                raise RuntimeError(json.dumps(res['exceptionDetails'])[:300])
            return res.get('result', {}).get('value')

        for _ in range(20):
            st = await ev("document.readyState + ':' + ((document.querySelector('#root')||{}).children||{length:-1}).length")
            if st.startswith('complete:') and not st.endswith(':-1') and not st.endswith(':0'):
                break
            await asyncio.sleep(2)
        await asyncio.sleep(3)
        print('click карта:', await ev("""(() => {
            const el = [...document.querySelectorAll('button,a')].find(e => /Открыть карту/i.test(e.textContent||''));
            if (el) { el.click(); return 'clicked'; } return 'no-landing';
        })()"""))
        await asyncio.sleep(10)
        print('click лента:', await ev("""(() => {
            const el = [...document.querySelectorAll('button,a,[role=tab]')].find(e => (e.textContent||'').trim() === 'Лента');
            if (el) { el.click(); return 'clicked'; } return 'notfound';
        })()"""))
        await asyncio.sleep(8)
        for _ in range(4):
            await ev("(() => { const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+50);"
                     " (s[s.length-1]||document.scrollingElement).scrollTop += 2000; return 1; })()")
            await asyncio.sleep(1.5)
        out = await ev(r"""(() => {
            const lis = [...document.querySelectorAll('li')].filter(x => (x.innerText||'').trim().length > 15);
            return JSON.stringify({canvas: document.querySelectorAll('canvas').length,
                items: lis.map(x => x.innerText.replace(/\s+/g, ' ').slice(0, 120))});
        })()""")
        return json.loads(out)


def city_of(text):
    m = re.search(r'•\s*([^,•]+)', text)
    return norm(m.group(1)) if m else ''


def city_ok(card, item_text):
    ci = city_of(item_text)
    cc = norm(str(card.get('city') or '').split(',')[0])
    if not ci or not cc:
        return True
    return ci.startswith(cc) or cc.startswith(ci)


def main():
    data = asyncio.run(collect_list())
    cards = json.load(urllib.request.urlopen(SNAP, timeout=60)).get('cards') or []
    by_name = {}
    for c in cards:
        for name in {norm(c.get('title')), norm(c.get('title_ru')), norm(c.get('title_en'))}:
            if name:
                by_name.setdefault(name, []).append(c)

    items = data['items']
    checked = unknown = bad = 0
    for it in items:
        m = re.search(r'(\d{1,2})\.(\d{2})', it)
        md = (int(m.group(2)), int(m.group(1))) if m else None
        n = norm(re.split(r'\b(?:Пн|Вт|Ср|Чт|Пт|Сб|Вс)\b', it)[0])
        # имя в списке бывает ПРЕФИКСОМ чужой карточки («Olaf's Christmas Journey 2026» есть
        # и у лимасольской, и у никосийской постановки) => берём самое ДЛИННОЕ совпадение
        # и требуем совпадения города из строки списка (ложный DEFECT 1209)
        best = None
        for name, cs in by_name.items():
            if len(name) > 8 and name in n:
                cand = [c for c in cs if city_ok(c, it)]
                if cand and (best is None or len(name) > best[0]):
                    best = (len(name), cand)
        hit = best[1] if best else None
        if not hit:
            unknown += 1
            continue
        checked += 1
        if not md:
            continue
        for c in hit:
            sd = c.get('start_date') or ''
            if (finished(c) and sd[:4] == '2026'
                    and int(sd[5:7]) == md[0] and int(sd[8:10]) == md[1]):
                bad += 1
                print('ЗАВЕРШЁННОЕ В ЛЕНТЕ:', it[:90], '| карточка', sd, c.get('end_date'))
                break

    print(f"canvas={data['canvas']} items={len(items)} matched={checked} unknown={unknown} DEFECTS={bad}")
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
