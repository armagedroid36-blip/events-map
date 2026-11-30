#!/usr/bin/env python3
"""Зонд 1173b: структура вида «Календарь» и переключение месяца/города."""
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

        info = await ev("""(() => {
            const main = document.querySelector('main') || document.body;
            const txt = (main.innerText||'').replace(/\\s+/g,' ');
            const months = (txt.match(/[А-Яа-яЁё]+ 20\\d\\d/g)||[]).slice(0,6);
            const btn = [...document.querySelectorAll('button')].map(b=>(b.textContent||'').trim()).filter(t=>t&&t.length<4);
            const grid = document.querySelectorAll('[role=grid],[role=gridcell],.calendar,.calendar-grid,[class*=calen]').length;
            return JSON.stringify({txt: txt.slice(0,400), months, smallBtns: btn.slice(0,30), gridEls: grid,
              li: [...document.querySelectorAll('li')].map(x=>(x.innerText||'').replace(/\\s+/g,' ').slice(0,90)).slice(0,12)});
        })()""")
        print(json.dumps(json.loads(info), ensure_ascii=False, indent=1)[:2500])

        # фильтр по городу: сменить страну на Кипр и посмотреть, меняется ли календарь
        before = await ev("(() => document.querySelectorAll('li').length)()")
        sel = await ev("""(() => {
            const s=[...document.querySelectorAll('select')].find(x=>/Вьетнам|Любая страна/.test(x.innerText||''));
            if(!s) return 'no-select';
            s.value = [...s.options].find(o=>/Кипр/.test(o.textContent)).value;
            s.dispatchEvent(new Event('change',{bubbles:true}));
            return 'set:'+s.value;
        })()""")
        print('фильтр страна:', sel)
        await asyncio.sleep(6)
        after = await ev("""(() => {
            const lis=[...document.querySelectorAll('li')].filter(x=>(x.innerText||'').trim().length>10);
            const dates=lis.map(x=>(x.innerText.match(/\\d{1,2} [а-яА-Я]+ 20\\d\\d/)||[''])[0]).filter(Boolean);
            return JSON.stringify({li:lis.length, dates:[...new Set(dates)].slice(0,8),
              first: lis.slice(0,4).map(x=>x.innerText.replace(/\\s+/g,' ').slice(0,90))});
        })()""")
        print('после фильтра:', json.loads(after))
        print('li до:', before)
        return 0


def main():
    return asyncio.run(probe())


if __name__ == '__main__':
    sys.exit(main())
