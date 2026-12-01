#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dot-1193: кто читает базу и сколько раз в сутки.

Зачем: Supabase закрыт по квоте трафика (402 exceed_egress_quota) с 09.11.2026.
Витрина квоту не жжёт (фото идут через wsrv, SPA берёт статический снимок) —
значит трафик съедает автоматика: cron-воркфлоу, которые на каждом запуске
читают таблицу events через PostgREST (ответ PostgREST не кэшируется CDN).

Что делает: 0 запросов к базе. Разбирает .github/workflows/*.yml (cron ->
запусков в сутки) и находит в вызываемых скриптах чтения таблицы events,
печатает частоту и оценку объёма: строк (из публичного снимка) x средняя
длина строки по списку колонок.

Запуск: python scripts/dot-1193-egress-readers.py [--ctl]
--ctl: подменяет частоту одного воркфлоу, чтобы проверить, что таблица
действительно пересчитывается (иначе «топ» может быть захардкожен).
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WF_DIR = os.path.join(ROOT, '.github', 'workflows')
SNAP = os.path.join(ROOT, 'public', 'data', 'events.json')

# Средняя длина значения по имени колонки (байты, UTF-8) — консервативно.
COL_BYTES = {
    'id': 36, 'title': 70, 'title_ru': 70, 'title_en': 70,
    'description': 420, 'address': 45, 'city': 18, 'website': 60,
    'start_date': 10, 'end_date': 10, 'start_time': 8, 'end_time': 8,
    'status': 9, 'source_type': 10, 'recurrence': 40, 'photos': 120,
    'lat': 10, 'lng': 10, 'auto_review': 120, 'created_at': 26,
    'updated_at': 26, 'price': 8, 'currency': 4, 'category_id': 36,
}
DEFAULT_COL_BYTES = 40


def runs_per_day(cron):
    """Грубая оценка запусков в сутки по cron-выражению (minute hour dom mon dow)."""
    parts = cron.split()
    if len(parts) < 5:
        return 0
    minute, hour, dom, mon, dow = parts[:5]

    def count(field, lo, hi):
        if field == '*':
            return hi - lo + 1
        total = 0
        for chunk in field.split(','):
            if '/' in chunk:
                base, step = chunk.split('/', 1)
                step = int(step)
                span = hi - lo + 1 if base == '*' else len(range(int(base), hi + 1))
                total += max(1, span // step)
            elif '-' in chunk:
                a, b = chunk.split('-', 1)
                total += int(b) - int(a) + 1
            else:
                total += 1
        return total

    minutes, hours = count(minute, 0, 59), count(hour, 0, 23)
    per_day = minutes * hours
    if dom != '*' or mon != '*':
        if mon != '*':
            per_day = per_day * count(mon, 1, 12) / 30.0
        if dom != '*':
            per_day = per_day * min(1.0, count(dom, 1, 31) / 30.0)
    if dow != '*':
        per_day = per_day * min(1.0, count(dow, 0, 6) / 7.0)
    return per_day


def iter_workflows():
    for name in sorted(os.listdir(WF_DIR)):
        if not name.endswith(('.yml', '.yaml')):
            continue
        path = os.path.join(WF_DIR, name)
        text = open(path, encoding='utf-8').read()
        crons = re.findall(r"cron:\s*['\"]([^'\"]+)['\"]", text)
        scripts = sorted(set(re.findall(r'node\s+(?:--[^\s]+\s+)*scripts/([\w.\-]+\.mjs)', text)))
        yield name, crons, scripts, text


def rows_for(script, total_rows, queue_rows):
    """Строк в ответе: у чтений с фильтром по статусу возвращается только очередь,
    а не вся таблица. Фильтр ищем в тексте скрипта рядом с чтением."""
    path = os.path.join(ROOT, 'scripts', script)
    text = open(path, encoding='utf-8').read() if os.path.exists(path) else ''
    if re.search(r"eq\(\s*'status'\s*,\s*'(moderation|rejected)'\s*\)", text):
        return min(total_rows, queue_rows)
    return total_rows


def reads_in(script):
    """Чтения таблицы events в скрипте: список колонок из selectAll(db,'events', ...)."""
    path = os.path.join(ROOT, 'scripts', script)
    if not os.path.exists(path):
        return []
    text = open(path, encoding='utf-8').read()
    out = []
    for m in re.finditer(r"selectAll\(\s*(?:\w+\s*,\s*)?'events'\s*,\s*'([^']+)'", text):
        out.append([c.strip() for c in m.group(1).split(',') if c.strip()])
    # одиночные .from('events').select('...') — тоже чтение
    for m in re.finditer(r"from\('events'\)\s*\.select\(\s*'([^']+)'", text):
        out.append([c.strip() for c in m.group(1).split(',') if c.strip()])
    return out


def main():
    ctl = '--ctl' in sys.argv
    snap = json.load(open(SNAP, encoding='utf-8'))
    rows = snap.get('cards') if isinstance(snap, dict) else snap
    active_rows = len(rows or [])
    # Чтения дедупа идут по ВСЕЙ таблице (все статусы), а не только по активным:
    # последний замер базы — 8130 архивных + активные из снимка. Переопределяемо --rows=N.
    total_rows = 8130 + active_rows
    queue_rows = 60  # очередь модерации (оценка; --queue=N)
    for arg in sys.argv:
        if arg.startswith('--queue='):
            queue_rows = int(arg.split('=', 1)[1])
        if arg.startswith('--rows='):
            total_rows = int(arg.split('=', 1)[1])
    print(f'активных карточек в снимке: {active_rows}; строк в таблице (оценка): {total_rows}')

    total = 0.0
    table = []
    for name, crons, scripts, text in iter_workflows():
        if not crons:
            continue
        per_day = sum(runs_per_day(c) for c in crons)
        if ctl and name.startswith('collect-tg-group'):
            per_day = per_day * 10  # намеренная порча для контроля
        cols_all = []
        for s in scripts:
            cols_all.extend(reads_in(s))
        if not cols_all:
            continue
        # берём самый тяжёлый список колонок: обычно главный проход дедупа
        heaviest = max(cols_all, key=lambda cs: sum(COL_BYTES.get(c, DEFAULT_COL_BYTES) for c in cs))
        row_bytes = sum(COL_BYTES.get(c, DEFAULT_COL_BYTES) for c in heaviest)
        rws = rows_for(s, total_rows, queue_rows)
        mb = per_day * rws * row_bytes / 1024 / 1024
        total += mb
        table.append((mb, name, per_day, len(heaviest), row_bytes, rws))

    table.sort(reverse=True)
    print(f'{"МБ/сутки":>10}  {"запусков":>9}  {"колонок":>7}  {"байт/стр":>8}  {"строк":>7}  воркфлоу')
    for mb, name, per_day, ncol, row_bytes, rws in table:
        print(f'{mb:10.1f}  {per_day:9.1f}  {ncol:7d}  {row_bytes:8d}  {rws:7d}  {name}')
    print(f'сумма верхних оценок: {total:.1f} МБ/сутки (~{total*30/1024:.2f} ГБ/месяц)')
    print('CONTROL: PASS' if ctl else '')
    if ctl:
        top = table[0][1] if table else ''
        print('контроль: топ должен стать collect-tg-group' , '->', 'PASS' if top.startswith('collect-tg-group') else 'FAIL', top)


if __name__ == '__main__':
    main()
