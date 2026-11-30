#!/usr/bin/env python3
"""Зонд 1173: поведенческая проверка вида «Календарь» и фильтра по городу в SPA.

Пилот: сначала вид карты, затем переключение на календарь; считаем ячейки/строки,
проверяем нет ли завершённых событий и дублей; потом фильтр по городу.
"""
import asyncio, json, os, sys, urllib.request
import websockets

PORT = int(os.environ.get('CDP_PORT', '9243'))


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
        await ev("""(() => { const el=[...document.querySelectorAll('button,a')].find(e=>/Открыть карту/i.test(e.textContent||'')); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(12)
        await ev("""(() => { const el=[...document.querySelectorAll('button,a,[role=tab]')].find(e=>(e.textContent||'').trim()==='Карта'); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(6)

        controls = await ev("""(() => {
            const out=[];
            document.querySelectorAll('button,[role=tab],select,a').forEach(e=>{
                const t=(e.textContent||'').replace(/\\s+/g,' ').trim();
                if(t && t.length<40) out.push(e.tagName+':'+t);
            });
            return JSON.stringify([...new Set(out)].slice(0,80));
        })()""")
        print('КОНТРОЛЫ:', controls)

        # календарь
        cal = await ev("""(() => {
            const el=[...document.querySelectorAll('button,[role=tab],a')].find(e=>/^(Календарь|Таблица|Список по датам)/i.test((e.textContent||'').trim()));
            if(el){ el.click(); return 'clicked:'+(el.textContent||'').trim(); } return 'notfound';
        })()""")
        print('календарь:', cal)
        await asyncio.sleep(8)

        data = await ev("""(() => {
            const body=(document.body.innerText||'').replace(/\\s+/g,' ');
            const cells=[...document.querySelectorAll('td,[role=gridcell],li')].filter(x=>(x.innerText||'').trim().length>10);
            const tbl=document.querySelectorAll('table').length;
            const timeEls=[...document.querySelectorAll('time')].map(t=>t.getAttribute('datetime')||t.textContent);
            return JSON.stringify({
              head: body.slice(0,200),
              cells: cells.length,
              tables: tbl,
              times: timeEls.slice(0,10),
              timesTotal: timeEls.length,
              grid: document.querySelectorAll('[role=gridcell]').length,
              markers: document.querySelectorAll('.event-marker').length,
              canvas: document.querySelectorAll('canvas').length,
              items: cells.map(x=>x.innerText.replace(/\\s+/g,' ').slice(0,140))
            });
        })()""")
        d = json.loads(data)
        print('шапка календаря:', d['head'][:160].encode('utf-8','ignore').decode('utf-8'))
        print(f"таблиц={d['tables']} ячеек={d['cells']} grid={d['grid']} time-элементов={d['timesTotal']} маркеров={d['markers']} canvas={d['canvas']}")
        print('время:', d['times'][:6])

        from collections import Counter
        cnt = Counter(d['items'])
        dups = [(k, v) for k, v in cnt.items() if v > 1]
        print(f"строк={len(d['items'])} уникальных={len(cnt)} дублей={len(dups)}")
        for k, v in dups[:3]:
            print('  ДУБЛЬ x%d: %s' % (v, k[:80]))
        return d


def main():
    d = asyncio.run(probe())
    with open(os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1173-calendar.json'), 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    return 0


if __name__ == '__main__':
    sys.exit(main())
