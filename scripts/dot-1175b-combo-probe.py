#!/usr/bin/env python3
"""Зонд 1175b: КОМБИНАЦИЯ фильтров (категория+страна) и пустая опция «Другое»."""
import asyncio, json, os, sys, urllib.request
import websockets

PORT = int(os.environ.get('CDP_PORT', '9245'))
OTHER = '422eec7b-b448-4bad-a0d9-2b6b44340651'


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
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=40))
                if msg.get('id') == seq:
                    return msg

        async def ev(expr):
            r = await send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
            res = r.get('result', {})
            if 'exceptionDetails' in res:
                raise RuntimeError(json.dumps(res['exceptionDetails'])[:400])
            return res.get('result', {}).get('value')

        async def setv(idx, val):
            return await ev("""(() => {
              const v=%s, i=%d;
              const s=document.querySelectorAll('select')[i];
              if(!s) return 'no select '+i;
              const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
              setter.call(s, v);
              s.dispatchEvent(new Event('input',{bubbles:true}));
              s.dispatchEvent(new Event('change',{bubbles:true}));
              return 'select#'+i+'='+s.value;
            })()""" % (json.dumps(val), idx))

        async def st(tag):
            v = await ev("""(() => JSON.stringify({
                 markers: document.querySelectorAll('.event-marker').length,
                 rows: [...document.querySelectorAll('li')].map(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()).filter(x=>x.length>20).length,
                 head: (document.body.innerText||'').replace(/\\s+/g,' ').slice(0,70)}))()""")
            d = json.loads(v)
            print('%s markers=%s rows=%s head=%s' % (tag, d['markers'], d['rows'], d['head'].encode('utf-8', 'ignore').decode('utf-8')))
            return d

        out = {}
        print(await setv(0, ''))
        print(await setv(1, ''))
        await asyncio.sleep(8)
        out['base'] = await st('A) база')
        print(await setv(0, OTHER))
        await asyncio.sleep(8)
        out['other'] = await st('B) Другое')
        print(await setv(0, 'theatre'))
        print(await setv(1, 'cyprus'))
        await asyncio.sleep(9)
        out['theatre_cy'] = await st('C) Театры+Кипр')
        print(await setv(1, 'vietnam'))
        await asyncio.sleep(9)
        out['theatre_vn'] = await st('D) Театры+Вьетнам')
        return out


def main():
    d = asyncio.run(probe())
    p = os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1175b-combo.json')
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    print('сохранено:', p)
    return 0


if __name__ == '__main__':
    sys.exit(main())
