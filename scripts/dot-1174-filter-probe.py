#!/usr/bin/env python3
"""Зонд 1174: поведенческая проверка ФИЛЬТРОВ SPA (страна/город/категория).

Питфол 1173: React-контролируемый select не принимает dispatchEvent('change') с
прямым присваиванием value — нужен нативный setter HTMLSelectElement.prototype.value
(иначе значение откатывается и фильтр "не работает" ложно).

Запуск:
  1) msedge.exe --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader \
       --remote-debugging-port=9243 --window-size=390,844 \
       --user-data-dir=%LOCALAPPDATA%/Temp/edge_dot1174 https://mypins.site/
  2) CDP_PORT=9243 python scripts/dot-1174-filter-probe.py

Секции: A) инвентарь контролов; B) базовый счётчик; C) фильтр по городу;
D) проверка «все показанные карточки из этого города + счётчик = маркеры».
"""
import asyncio, json, os, sys, urllib.request
import websockets

PORT = int(os.environ.get('CDP_PORT', '9243'))
CITY = os.environ.get('CITY', 'Лимасол')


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

        # A) инвентарь select-ов
        inv = await ev("""(() => {
          const out=[];
          document.querySelectorAll('select').forEach((s,i)=>{
            out.push({i, n:s.options.length, opts:[...s.options].slice(0,8).map(o=>o.value+'|'+o.textContent.trim()),
                      val:s.value, cls:(s.className||'').slice(0,60)});
          });
          return JSON.stringify(out);
        })()""")
        selects = json.loads(inv)
        print('A) SELECT-ОВ:', len(selects))
        for s in selects:
            print('  #%d opts=%d val=%s :: %s' % (s['i'], s['n'], s['val'], ' ; '.join(s['opts'])[:200]))

        base = await ev("""(() => {
          const t=(document.body.innerText||'').replace(/\\s+/g,' ');
          const m=t.match(/(\\d[\\d\\s]*)\\s*(?:событи|найдено|Найдено)/i);
          return JSON.stringify({
            head: t.slice(0,120),
            markers: document.querySelectorAll('.event-marker').length,
            cards: document.querySelectorAll('[data-event-card],.event-card,li').length,
            counterText: m ? m[0] : null
          });
        })()""")
        print('B) БАЗА:', base)

        # C) фильтр по городу — native setter
        res = await ev("""(() => {
          const CITY = %s;
          const sels=[...document.querySelectorAll('select')];
          let target=null, opt=null;
          for (const s of sels) {
            const o=[...s.options].find(o=>o.textContent.trim()===CITY || new RegExp(CITY,'i').test(o.textContent));
            if (o) { target=s; opt=o; break; }
          }
          if (!target) return JSON.stringify({ok:false, reason:'no city option in selects'});
          const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
          setter.call(target, opt.value);
          target.dispatchEvent(new Event('input',{bubbles:true}));
          target.dispatchEvent(new Event('change',{bubbles:true}));
          return JSON.stringify({ok:true, value:target.value, text:opt.textContent.trim(), now:target.value});
        })()""" % json.dumps(CITY))
        print('C) УСТАНОВКА ФИЛЬТРА:', res)
        await asyncio.sleep(8)

        # D) эффект
        eff = await ev("""(() => {
          const t=(document.body.innerText||'').replace(/\\s+/g,' ');
          const m=t.match(/(\\d[\\d\\s]*)\\s*(?:событи|найдено|Найдено)/i);
          const sels=[...document.querySelectorAll('select')].map(s=>s.value+'|'+(s.options[s.selectedIndex]||{}).textContent);
          const rows=[...document.querySelectorAll('li,.event-card,[data-event-card]')]
            .map(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()).filter(x=>x.length>12).slice(0,15);
          return JSON.stringify({
            markers: document.querySelectorAll('.event-marker').length,
            counterText: m ? m[0] : null,
            selects: sels,
            rows: rows
          });
        })()""")
        d = json.loads(eff)
        print('D) ПОСЛЕ ФИЛЬТРА: markers=%s counter=%s' % (d['markers'], d['counterText']))
        print('   selects:', d['selects'])
        for r in d['rows'][:8]:
            print('   •', r[:110].encode('utf-8', 'ignore').decode('utf-8'))
        return {'inv': selects, 'base': json.loads(base), 'set': json.loads(res), 'eff': d}


def main():
    d = asyncio.run(probe())
    p = os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1174-filter.json')
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    print('сохранено:', p)
    return 0


if __name__ == '__main__':
    sys.exit(main())
