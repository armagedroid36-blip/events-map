#!/usr/bin/env python3
"""Префлайт очереди пинов 1178/1179/1180/1181 против ЗАМОРОЖЕННОГО снимка.

Зачем: 402 (egress) держит базу, apply-скрипты ждут снятия квоты. Между тем снимок
прода (public/data/events.json) стареет: карточка могла уйти в архив, сменить город,
или уже быть поправленной другим прогоном. Префлайт сверяет ЦЕЛИ всех 4 скриптов
со снимком ДО применения: печатает число ПРОВЕРЕННЫХ ГЕЙТОВ (а не только найденных id).

Гейты на каждую цель (5):
  G1 id есть в снимке
  G2 карточка в снимке (снимок = только активные)
  G3 city начинается с ожидаемого города скрипта
  G4 текущий пин в пределах 0.2 км от фолбэк-константы скрипта (цель ещё на фолбэке)
  G5 новый пин дальше 0.3 км от фолбэка (есть что править)

CTL=1 — контроль сенсора: портит fb первой цели — префлайт ОБЯЗАН показать ровно
её расхождение по G4, иначе счётчик гейтов фальшивый.

Запуск: python scripts/dot-1182-pin-queue-preflight.py [--ctl]
"""
import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SNAP = os.path.join(ROOT, 'public', 'data', 'events.json')
SCRIPTS = [
    'dot-1178-bali-venue-pin-fix.mjs',
    'dot-1179-canggu-legian-pin-fix.mjs',
    'dot-1180-vn-venue-pin-fix.mjs',
    'dot-1181-vn-venue-name-pin-fix.mjs',
]

RE_CONST = re.compile(r'^const\s+([A-Z][A-Z0-9_]{1,})\s*=\s*\{\s*lat:\s*(-?[\d.]+)\s*,\s*lng:\s*(-?[\d.]+)\s*\}', re.M)
RE_TGT = re.compile(
    r"\{\s*id:\s*'([0-9a-f-]{36})',\s*city:\s*'([^']*)',\s*"
    r"fb:\s*(?:\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]|([A-Z][A-Z0-9_]*)),\s*to:\s*([A-Z][A-Z0-9_]*)"
)
FB_TOL_KM = 0.2
MIN_SHIFT_KM = 0.3


def km(a, b):
    R = 6371.0
    p = math.pi / 180
    dlat = (b[0] - a[0]) * p
    dlng = (b[1] - a[1]) * p
    h = math.sin(dlat / 2) ** 2 + math.cos(a[0] * p) * math.cos(b[0] * p) * math.sin(dlng / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def load_targets():
    out = []
    for name in SCRIPTS:
        path = os.path.join(ROOT, 'scripts', name)
        src = open(path, encoding='utf-8').read()
        consts = {m.group(1): (float(m.group(2)), float(m.group(3))) for m in RE_CONST.finditer(src)}
        n = 0
        for m in RE_TGT.finditer(src):
            tid, city, flat, flng, fbalias, alias = m.groups()
            if flat is not None:
                fb = (float(flat), float(flng))
            elif fbalias in consts:
                fb = consts[fbalias]
            else:
                print(f'!! {name}: fb-константа {fbalias} не разобрана — цель {tid[:8]} пропущена')
                continue
            if alias not in consts:
                print(f'!! {name}: константа {alias} не разобрана — цель {tid[:8]} пропущена')
                continue
            out.append({
                'script': name, 'id': tid, 'city': city,
                'fb': fb, 'to': consts[alias], 'alias': alias,
            })
            n += 1
        print(f'{name}: целей {n}, констант {len(consts)}')
    return out


def main():
    ctl = '--ctl' in sys.argv or os.environ.get('CTL') == '1'
    snap = json.load(open(SNAP, encoding='utf-8'))
    cards = {c['id']: c for c in snap['cards']}
    print(f"Снимок: {snap['generated_at']} карточек {len(cards)}")

    targets = load_targets()
    if ctl and targets:
        t = targets[0]
        t['fb'] = (t['fb'][0] + 0.05, t['fb'][1])  # ~5.5 км: G4 обязан сломаться
        print(f"CTL: fb первой цели ({t['id'][:8]}) сдвинут на +0.05° — ожидаю ровно 1 расхождение G4")

    gates = 0
    fails = []
    for t in targets:
        c = cards.get(t['id'])
        cur = (float(c['lat']), float(c['lng'])) if c and c.get('lat') is not None else None
        checks = [
            ('G1', bool(c), 'нет в снимке'),
            ('G2', bool(c) and (c.get('status') in (None, 'active')), f"status={c.get('status') if c else '-'}"),
            ('G3', bool(c) and str(c.get('city') or '').startswith(t['city']), f"city={c.get('city') if c else '-'}"),
            ('G4', cur is not None and km(cur, t['fb']) <= FB_TOL_KM,
             f"пин {cur} от фолбэка {t['fb']} = {km(cur, t['fb']):.2f} км" if cur else 'нет пина'),
            ('G5', km(t['fb'], t['to']) > MIN_SHIFT_KM, f"сдвиг {km(t['fb'], t['to']):.2f} км"),
        ]
        for g, ok, why in checks:
            gates += 1
            if not ok:
                fails.append(f"{g} {t['script'].split('-')[0]}-{t['id'][:8]} ({t['city']}): {why}")

    print(f'\nЦЕЛЕЙ: {len(targets)}  ГЕЙТОВ ПРОВЕРЕНО: {gates}  ПРОВАЛОВ: {len(fails)}')
    for f in fails:
        print('  FAIL', f)
    if ctl:
        ok = gates == len(targets) * 5 and len(fails) == 1 and fails[0].startswith('G4')
        print('КОНТРОЛЬ:', 'PASS' if ok else 'FAIL (сенсор не считает гейты)')
        return 0 if ok else 1
    return 0 if not fails else 2


if __name__ == '__main__':
    sys.exit(main())
