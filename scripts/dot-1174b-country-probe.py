#!/usr/bin/env python3
"""Зонд 1174b: поведение фильтра ПО СТРАНЕ в SPA (native setter) — маркеры/список/счётчик."""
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
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=40))
                if msg.get('id') == seq:
                    return msg

        async def ev(expr):
            r = await send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
            res = r.get('result', {})
            if 'exceptionDetails' in res:
                raise RuntimeError(json.dumps(res['exceptionDetails'])[:400])
            return res.get('result', {}).get('value')

        async def state(tag):
            v = await ev("""(() => {
              const s=[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='cyprus'||o.value==='vietnam'));
              const rows=[...document.querySelectorAll('li,.event-card,[data-event-card]')]
                 .map(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()).filter(x=>x.length>12);
              const cur={IDR:0,VND:0,EUR:0,USD:0,RUB:0};
              rows.forEach(r=>{for(const k in cur) if(r.includes(k)) cur[k]++;});
              return JSON.stringify({sel:s?s.value:null, markers:document.querySelectorAll('.event-marker').length,
                                     rows:rows.length, cur});
            })()""")
            d = json.loads(v)
            print('%s sel=%s markers=%s rows=%s cur=%s' % (tag, d['sel'], d['markers'], d['rows'], d['cur']))
            return d

        async def setc(val):
            return await ev("""(() => {
              const v=%s;
              const s=[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='cyprus'||o.value==='vietnam'));
              if(!s) return 'no country select';
              const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
              setter.call(s, v);
              s.dispatchEvent(new Event('input',{bubbles:true}));
              s.dispatchEvent(new Event('change',{bubbles:true}));
              return 'set '+v+' now='+s.value;
            })()""" % json.dumps(val))

        await state('A) вход')
        print(await setc('vietnam')); await asyncio.sleep(7); await state('B) Вьетнам')
        print(await setc('')); await asyncio.sleep(7); await state('C) Любая страна')
        print(await setc('cyprus')); await asyncio.sleep(7); await state('D) Кипр')
        # переключиться на вид «Лента» и проверить, фильтруется ли список
        await ev("""(() => { const el=[...document.querySelectorAll('button,[role=tab],a')].find(e=>(e.textContent||'').trim()==='Лента'); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(8)
        v = await ev("""(() => {
          const rows=[...document.querySelectorAll('li')].map(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()).filter(x=>x.length>20);
          const cur={IDR:0,VND:0,EUR:0};
          rows.forEach(r=>{for(const k in cur) if(r.includes(k)) cur[k]++;});
          const t=(document.body.innerText||'').replace(/\\s+/g,' ');
          return JSON.stringify({rows:rows.length, cur, head:t.slice(0,90),
             sample:rows.slice(0,4).map(r=>r.slice(0,70))});
        })()""")
        d = json.loads(v)
        print('E) ЛЕНТА при фильтре Кипр: rows=%s cur=%s head=%s' % (d['rows'], d['cur'], d['head'].encode('utf-8','ignore').decode('utf-8')))
        for s in d['sample']:
            print('   •', s.encode('utf-8','ignore').decode('utf-8'))
        return d


def main():
    d = asyncio.run(probe())
    p = os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1174b-country.json')
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    print('сохранено:', p)
    return 0


if __name__ == '__main__':
    sys.exit(main())
