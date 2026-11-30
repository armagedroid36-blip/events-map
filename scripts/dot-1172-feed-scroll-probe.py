#!/usr/bin/env python3
"""Зонд витрины: бесконечная лента SPA — где кончается, нет ли дублей МЕЖДУ
порциями (карточка, пришедшая второй раз на следующей странице) и что в шапке.

Запуск (CDP на headless Edge, как в 1171):
  1) msedge.exe --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader \
       --remote-debugging-port=9243 --window-size=390,844 \
       --user-data-dir=%LOCALAPPDATA%/Temp/edge_dot1172 https://mypins.site/
  2) CDP_PORT=9243 STEPS=20 python scripts/dot-1172-feed-scroll-probe.py

Питфол навигации (поймала на себе 30.11): клик «Лента» на лендинге возвращает на
лендинг (8 li SEO-блока, scrollH 751) — сначала открыть карту («Открыть карту»
или вкладка «Карта»), потом «Лента».

Питфол замера (поймала на себе 30.11): накапливать ВСЕ увиденные строки в один
счётчик нельзя — DOM держит ранее загруженные карточки, и повторное чтение того
же списка даёт «398 дублей из 458». Дубль = строка, впервые пришедшая на шаге N,
которая уже была на шагах < N (сравнение с накопленным множеством).
"""
import asyncio
import json
import os
import re
import sys
import urllib.request

import websockets

PORT = int(os.environ.get('CDP_PORT', '9243'))
STEPS = int(os.environ.get('STEPS', '20'))


async def probe():
    tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json', timeout=10))
    page = [t for t in tabs if t.get('type') == 'page' and 'mypins.site' in t.get('url', '')][0]
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2 ** 26) as ws:
        seq = 0

        async def send(method, params):
            nonlocal seq
            seq += 1
            await ws.send(json.dumps({"id": seq, "method": method, "params": params}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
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
        print('landing:', await ev("""(() => {
            const el = [...document.querySelectorAll('button,a')].find(e => /Открыть карту/i.test(e.textContent||''));
            if (el) { el.click(); return 'clicked'; } return 'no-landing';
        })()"""))
        await asyncio.sleep(10)
        await ev("""(() => { const el=[...document.querySelectorAll('button,a,[role=tab]')].find(e=>(e.textContent||'').trim()==='Карта'); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(6)
        print('feed:', await ev("""(() => {
            const el = [...document.querySelectorAll('button,a,[role=tab]')].find(e => (e.textContent||'').trim() === 'Лента');
            if (el) { el.click(); return 'clicked'; } return 'notfound';
        })()"""))
        await asyncio.sleep(8)

        head = await ev("(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,260)")
        print('шапка:', (head or '').encode('utf-8', 'ignore').decode('utf-8'))

        sizes = []
        prev_n = 0
        stall = 0
        last_items = []
        for step in range(STEPS):
            out = await ev(r"""(() => {
                const lis = [...document.querySelectorAll('li')].filter(x => (x.innerText||'').trim().length > 15);
                const s = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 50);
                return JSON.stringify({
                    items: lis.map(x => x.innerText.replace(/\s+/g, ' ').slice(0, 160)),
                    markers: document.querySelectorAll('.event-marker').length,
                    scrollTop: (s[s.length-1]||document.scrollingElement).scrollTop || 0,
                    scrollH: (s[s.length-1]||document.scrollingElement).scrollHeight || 0
                });
            })()""")
            d = json.loads(out)
            n = len(d['items'])
            sizes.append((n, d['markers'], d['scrollTop'], d['scrollH']))
            last_items = d['items']
            if n == prev_n:
                stall += 1
                if stall >= 3:
                    sizes.append(('STOP', 0, 0, 0))
                    break
            else:
                stall = 0
            prev_n = n
            for _ in range(2):
                await ev("(() => { const s=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+50);"
                         " (s[s.length-1]||document.scrollingElement).scrollTop += 2500; return 1; })()")
                await asyncio.sleep(1.2)
        from collections import Counter
        cnt = Counter(i[:160] for i in last_items)
        dups = [(k, v) for k, v in cnt.items() if v > 1]
        return {'sizes': sizes, 'unique': len(cnt), 'dups': dups}


def main():
    r = asyncio.run(probe())
    for i, (n, mk, st_, sh) in enumerate(r['sizes'], 1):
        print(f'  шаг {i}: карточек={n} маркеров={mk} scrollTop={st_} of {sh}')
    print(f"уникальных строк={r['unique']} дублей между порциями={len(r['dups'])}")
    for k, v in r['dups'][:5]:
        print(f'  ДУБЛЬ x{v}: {k[:90]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
