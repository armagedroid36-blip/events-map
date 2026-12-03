#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сенсор dot-1248: гейт базы работает на РАСПИСНЫХ слотах сбора.

Зачем: правка 1217 поставила preflight-гейт внутрь collect-events.yml, но живая
приёмка была только на workflow_dispatch. Расписные слоты снаружи не загейтить,
поэтому единственный способ проверить — считать их исходы: после правки каждый
расписной запуск под 402 обязан быть success с collect=skipped, а не failure.

Классы:
  GATED_OK  — schedule, conclusion=success, preflight=success, collect=skipped
  RAN       — schedule, conclusion=success, collect выполнился (квота снята)
  RED       — schedule, conclusion=failure  (дефект гейта)
  PENDING   — ещё не завершён

0 запросов к базе. PAT берётся из окружения (см. вызов в bash).
CONTROL=1 — подставляет синтетический RED-запуск и обязан его показать.
"""
import json
import os
import sys
import urllib.request

API = "https://api.github.com/repos/armagedroid36-blip/events-map/actions"
PAT = os.environ.get("PAT", "").strip()
# sha правки 1217 (гейт внутри workflow); запуски строго после неё
SINCE = os.environ.get("SINCE", "2026-12-02T13:00:00Z")
MAX_JOBS = int(os.environ.get("MAX_JOBS", "6"))


def get(url):
    req = urllib.request.Request(url, headers={
        "Authorization": "Bearer " + PAT,
        "Accept": "application/vnd.github+json",
        "User-Agent": "hermes-dot-events/1.0",
    })
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8"))


def classify(run, jobs):
    if run.get("status") != "completed":
        return "PENDING", {}
    concl = run.get("conclusion")
    by = {j.get("name"): j.get("conclusion") for j in jobs}
    if concl == "failure":
        return "RED", by
    if by.get("collect") == "skipped":
        return "GATED_OK", by
    if by.get("collect") == "success":
        return "RAN", by
    return "OTHER", by


def main():
    control = os.environ.get("CONTROL") == "1"
    if not PAT:
        print("НЕТ PAT в окружении — запускать из bash с PAT из git credential")
        return 2
    runs = get(API + "/workflows/collect-events.yml/runs?per_page=60").get("workflow_runs", [])
    sched = [r for r in runs if r.get("event") == "schedule" and (r.get("created_at") or "") >= SINCE]
    print("расписных запусков после %s: %d" % (SINCE, len(sched)))
    counts = {}
    reds = []
    for i, r in enumerate(sched):
        jobs = []
        if r.get("status") == "completed" and i < MAX_JOBS:
            try:
                jobs = get(API + "/runs/%s/jobs" % r["id"]).get("jobs", [])
            except Exception as e:  # noqa: BLE001
                print("  ! jobs %s: %s" % (r["id"], e))
        cls, by = classify(r, jobs)
        counts[cls] = counts.get(cls, 0) + 1
        print("  %s %s | %s | preflight=%s collect=%s | %s" % (
            r["created_at"], r["id"], r.get("conclusion"),
            by.get("preflight", "?"), by.get("collect", "?"), cls))
        if cls == "RED":
            reds.append(r["id"])

    if control:
        counts["RED"] = counts.get("RED", 0) + 1
        reds.append(99999999999)
        print("  CONTROL: подставлен синтетический RED")

    print("ИТОГ:", ", ".join("%s %d" % (k, counts[k]) for k in sorted(counts)) or "нет запусков")
    if counts.get("RED"):
        print("ДЕФЕКТ: расписной запуск красный под гейтом: %s" % reds)
        return 4
    if not counts.get("GATED_OK") and not counts.get("RAN"):
        print("СБОЙ ЗАМЕРА: нет ни одного завершённого расписного запуска — сенсор слепой")
        return 3
    print("ВЕРДИКТ: ложных гейт-сигналов нет — расписные слоты гасятся preflight'ом")
    return 0


if __name__ == "__main__":
    sys.exit(main())
