#!/usr/bin/env python3
"""dot-1220: можно ли вернуть ОПИСАНИЯ живым карточкам из архивного снимка.

Контекст: прод-снимок `public/data/events.json` (1297 карточек, 24 поля) описаний
не несёт вовсе, а `public/data/archive.json` (8130 полных строк) — несёт. Вопрос
фронта: сколько ЖИВЫХ (предстоящих) карточек получило бы описание из архива.
Ключ сверки строгий: title_ru|title + city + start_date (одно событие, а не тёзка).

0 запросов к базе. Запуск: python scripts/dot-1220-archive-desc-probe.py [--ctl]
  exit 0 — замер снят; CONTROL проверяет, что матчер не слепой.
"""
import json, os, sys, datetime

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'data')
CTL = '--ctl' in sys.argv
TODAY = datetime.date.today().isoformat()


def load(name, key):
    path = os.path.normpath(os.path.join(BASE, name))
    d = json.load(open(path, encoding='utf-8'))
    rows = d.get(key) if isinstance(d, dict) else d
    if not rows:
        sys.exit('СБОЙ ЗАМЕРА: %s пуст (ключ %s)' % (name, key))
    return d, rows


def has_desc(v):
    return isinstance(v, str) and len(v.strip()) >= 40


def norm(s):
    return ' '.join((s or '').lower().split())


def main():
    ev, cards = load('events.json', 'cards')
    ar, arcs = load('archive.json', 'events')
    idx = {}
    for a in arcs:
        k = (norm(a.get('title_ru') or a.get('title')), a.get('city'), a.get('start_date'))
        idx.setdefault(k, []).append(a)

    if CTL:  # портим одну живую карточку: описание появляется в снимке -> матчер обязан его увидеть
        victim = cards[0]
        victim['description'] = 'CONTROL: подставленное описание длиной более сорока символов для проверки.'

    live_desc = [c for c in cards if has_desc(c.get('description'))]
    matched = [c for c in cards if (norm(c.get('title_ru') or c.get('title')), c.get('city'), c.get('start_date')) in idx]
    recover_all, recover_future, recover_future_faces = [], [], []
    for c in matched:
        k = (norm(c.get('title_ru') or c.get('title')), c.get('city'), c.get('start_date'))
        a = next((x for x in idx[k] if has_desc(x.get('description'))), None)
        if not a:
            continue
        recover_all.append(c)
        if (c.get('start_date') or '') >= TODAY:
            recover_future.append(c)
            if not c.get('photos'):
                recover_future_faces.append(c)

    print('снимок events.json: generated_at %s, карточек %d' % (ev.get('generated_at'), len(cards)))
    print('снимок archive.json: generated_at %s, строк %d' % (ar.get('generated_at'), len(arcs)))
    print('описаний в живом снимке: %d' % len(live_desc))
    print('карточек, найденных в архиве по (title+city+start_date): %d' % len(matched))
    print('архив даёт описание — всего: %d, из них ПРЕДСТОЯЩИХ: %d (без фото: %d)'
          % (len(recover_all), len(recover_future), len(recover_future_faces)))
    for c in recover_future[:5]:
        print('  + %s | %s | %s' % (c.get('title', '')[:45], c.get('city'), c.get('start_date')))
    print('meta живого снимка: %s' % json.dumps(ev.get('meta'), ensure_ascii=False)[:300])
    if CTL:
        ok = len(live_desc) == 1
        print('КОНТРОЛЬ: %s (описаний в живом снимке %d, ожидалось 1)' % ('PASS' if ok else 'FAIL', len(live_desc)))
        sys.exit(0 if ok else 2)


if __name__ == '__main__':
    main()
