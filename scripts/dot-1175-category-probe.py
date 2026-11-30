#!/usr/bin/env python3
"""Зонд 1175: поведение фильтра по КАТЕГОРИИ в SPA (native setter) — маркеры/лента/счётчик.

Последний незамерянный контрол витрины (1174 закрыл страну/цену/валюту/язык инвентарём,
здесь — категория, 19 опций).

Запуск:
  1) msedge.exe --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader \
       --remote-debugging-port=9243 --window-size=390,844 \
       --user-data-dir=%LOCALAPPDATA%/Temp/edge_dot1175 https://mypins.site/
  2) CDP_PORT=9243 python scripts/dot-1175-category-probe.py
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
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=40))
                if msg.get('id') == seq:
                    return msg

        async def ev(expr):
            r = await send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
            res = r.get('result', {})
            if 'exceptionDetails' in res:
                raise RuntimeError(json.dumps(res['exceptionDetails'])[:400])
            return res.get('result', {}).get('value')

        for _ in range(20):
            st = await ev("document.readyState + ':' + ((document.querySelector('#root')||{}).children||{length:-1}).length")
            if st.startswith('complete:') and not st.endswith(':-1') and not st.endswith(':0'):
                break
            await asyncio.sleep(2)
        await asyncio.sleep(3)
        await ev("""(() => { const el=[...document.querySelectorAll('button,a')].find(e=>/Открыть карту/i.test(e.textContent||'')); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(12)

        # A) инвентарь всех select с полным списком опций
        inv = await ev("""(() => {
          const out=[];
          document.querySelectorAll('select').forEach((s,i)=>{
            out.push({i, n:s.options.length, val:s.value,
                      opts:[...s.options].map(o=>o.value+'|'+o.textContent.trim())});
          });
          return JSON.stringify(out);
        })()""")
        selects = json.loads(inv)
        print('A) SELECT-ОВ:', len(selects))
        for s in selects:
            print('  #%d opts=%d val=%r :: %s' % (s['i'], s['n'], s['val'], ' ; '.join(s['opts'])[:260]))

        async def state(tag):
            v = await ev("""(() => {
              const t=(document.body.innerText||'').replace(/\\s+/g,' ');
              const m=t.match(/Найдено[^\\d]*(\\d[\\d\\s]*)/i) || t.match(/(\\d[\\d\\s]*)\\s*(?:событи|найдено)/i);
              const rows=[...document.querySelectorAll('li,.event-card,[data-event-card]')]
                 .map(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()).filter(x=>x.length>12);
              return JSON.stringify({counter:m?m[0]:null,
                 markers:document.querySelectorAll('.event-marker').length,
                 rows:rows.length, sample:rows.slice(0,6).map(r=>r.slice(0,60))});
            })()""")
            d = json.loads(v)
            print('%s counter=%s markers=%s rows=%s' % (tag, d['counter'], d['markers'], d['rows']))
            for s in d['sample']:
                print('   •', s.encode('utf-8', 'ignore').decode('utf-8'))
            return d

        async def setcat(val):
            return await ev("""(() => {
              const v=%s;
              const sels=[...document.querySelectorAll('select')];
              const s=sels.find(x=>[...x.options].some(o=>o.value===v));
              if(!s) return 'no select with '+v;
              const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
              setter.call(s, v);
              s.dispatchEvent(new Event('input',{bubbles:true}));
              s.dispatchEvent(new Event('change',{bubbles:true}));
              return 'set '+v+' now='+s.value+' label='+((s.options[s.selectedIndex]||{}).textContent||'').trim();
            })()""" % json.dumps(val))

        base = await state('B) база')
        res = {'inv': selects, 'base': base, 'cats': {}}
        for tag, val in (('C) theatre', 'theatre'), ('D) cinema', 'cinema')):
            print(await setcat(val))
            await asyncio.sleep(8)
            res['cats'][val] = await state(tag + ' после 8 с')
        # E) возврат к «любой категории» и проверка ленты при фильтре cinema
        print(await setcat('cinema'))
        await asyncio.sleep(2)
        await ev("""(() => { const el=[...document.querySelectorAll('button,[role=tab],a')].find(e=>(e.textContent||'').trim()==='Лента'); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(8)
        v = await ev("""(() => {
          const rows=[...document.querySelectorAll('li')].map(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()).filter(x=>x.length>20);
          return JSON.stringify({rows:rows.length, sample:rows.slice(0,8).map(r=>r.slice(0,70))});
        })()""")
        d = json.loads(v)
        print('E) ЛЕНТА при cinema: rows=%s' % d['rows'])
        for s in d['sample']:
            print('   •', s.encode('utf-8', 'ignore').decode('utf-8'))
        res['feed'] = d
        return res


def main():
    d = asyncio.run(probe())
    p = os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1175-category.json')
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    print('сохранено:', p)
    return 0


if __name__ == '__main__':
    sys.exit(main())
