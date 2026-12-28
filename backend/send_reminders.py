"""Отправка ежедневных напоминаний участникам (запускается каждый час из GitHub Actions).

    OWNER_ACTIVATION_CODE=... python -m backend.send_reminders
    python -m backend.send_reminders --keys        # сгенерировать ключи VAPID (один раз)

Адрес базы и публичный ключ берутся из переменных SUPABASE_URL / SUPABASE_KEY
или из файла deploy/supabase.json.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

from backend import webpush

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://pal2sheff.github.io/health-diary/"


def config() -> tuple[str, str]:
    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_KEY", "")
    cfg_file = ROOT / "deploy" / "supabase.json"
    if not (url and key) and cfg_file.exists():
        cfg = json.loads(cfg_file.read_text("utf-8"))
        url, key = cfg.get("url", ""), cfg.get("publishable_key", "")
    return url.rstrip("/"), key


def rpc(url: str, key: str, fn: str, args: dict):
    req = urllib.request.Request(f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(), method="POST",
                                 headers={"apikey": key, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.loads(res.read() or b"null")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"Ошибка {fn}: {e.code} {e.read()[:300]!r}") from None


def message(item: dict) -> dict:
    day = item["day"]
    when = "исходные данные" if day == 0 else f"{day}-й день" if day <= 14 else f"{day // 7}-я неделя"
    # Нейтральный текст: уведомление видно на заблокированном экране.
    sexes = item.get("sexes") or [item["sex"]]
    if len(sexes) > 1:  # положено заполнить несколько дневников — открываем главный экран
        return {"title": "Дневник исследования", "body": "Пора заполнить дневники за сегодня.", "url": "./index.html"}
    return {
        "title": "Дневник исследования",
        "body": f"Пора отметить самочувствие за сегодня ({when}).",
        "url": f"./index.html#/fill/{item['sex']}",
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--keys", action="store_true", help="сгенерировать ключи VAPID")
    args = ap.parse_args()
    if args.keys:
        pub, priv = webpush.generate_vapid()
        print(f"select hd_set_vapid('{pub}', '{priv}');")
        return 0

    code = os.environ.get("OWNER_ACTIVATION_CODE", "").strip()
    url, key = config()
    if not url or not code:
        print("::warning::Напоминания не отправлены: нужен секрет OWNER_ACTIVATION_CODE и подключённая база.")
        return 0
    act = rpc(url, key, "hd_owner_activate", {"p_code": code})
    token = act.get("token") if isinstance(act, dict) else None
    if not token:
        print(f"::error::Не удалось войти как владелец: {act.get('error') if isinstance(act, dict) else act}")
        return 1
    try:
        due = rpc(url, key, "hd_owner_push_due", {"p_token": token})
        items = due.get("items") or []
        if items and not due.get("vapid_private"):
            print("::error::В базе не заданы ключи VAPID (python -m backend.send_reminders --keys).")
            return 1
        sent, gone, failed = [], [], 0
        for it in items:
            try:
                status = webpush.send(it["endpoint"], it["p256dh"], it["auth"], message(it), due["vapid_private"], SITE)
            except Exception as e:  # одна ошибка не должна останавливать рассылку
                print(f"Ошибка отправки: {type(e).__name__}")
                failed += 1
                continue
            if status in (200, 201, 202):
                sent.append(it["id"])
            elif status in (404, 410):
                gone.append(it["id"])  # подписка больше не действует
            else:
                failed += 1
                print(f"Push-сервис ответил {status}")
        rpc(url, key, "hd_owner_push_done", {"p_token": token, "p_sent": sent, "p_gone": gone})
        print(f"Напоминаний: отправлено {len(sent)}, устаревших подписок удалено {len(gone)}, ошибок {failed}")
        return 0
    finally:
        rpc(url, key, "hd_owner_logout", {"p_token": token})


if __name__ == "__main__":
    sys.exit(main())
