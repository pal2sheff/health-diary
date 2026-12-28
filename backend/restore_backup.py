"""Восстановление базы Supabase из резервной копии.

1. Скачайте архив копии (GitHub → Actions → «Резервное копирование» → запуск → Artifacts) и распакуйте.
2. Расшифруйте (пароль — секрет BACKUP_PASSPHRASE):
       openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in backup-YYYYMMDD.json.enc -out backup.json
3. Подготовьте SQL:
       python -m backend.restore_backup backup.json > restore.sql
4. В Supabase → SQL Editor сначала выполните supabase/setup.sql (если проект новый), затем restore.sql.

ВНИМАНИЕ: restore.sql заменяет все текущие анкеты данными из копии.
Файлы backup.json и restore.sql содержат данные участников — удалите их после восстановления.
"""
from __future__ import annotations

import json
import sys


def lit(v) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, (dict, list)):
        v = json.dumps(v, ensure_ascii=False)
    return "'" + str(v).replace("'", "''") + "'"


def build(backup: dict) -> str:
    if backup.get("format") != "health-diary-backup-1":
        raise SystemExit("Это не резервная копия «Дневника исследования»")
    out = ["begin;", "delete from hd_entries;", "delete from hd_participants;",
           f"update hd_config set pepper = {lit(backup['pepper'])} where id = 1;"]
    pcols = ["id", "client_hash", "sex", "age_group", "start_date", "cycle_day_at_start", "profile", "created_at", "updated_at",
             "deleted_at"]
    ecols = ["id", "participant_id", "period", "filled_at", "data", "created_at", "updated_at", "deleted_at", "deleted_kind"]
    for p in backup["participants"]:
        out.append(f"insert into hd_participants ({', '.join(pcols)}) values ({', '.join(lit(p.get(c)) for c in pcols)});")
    for e in backup["entries"]:
        out.append(f"insert into hd_entries ({', '.join(ecols)}) values ({', '.join(lit(e.get(c)) for c in ecols)});")
    out += [
        "select setval(pg_get_serial_sequence('hd_participants', 'id'), coalesce((select max(id) from hd_participants), 1));",
        "select setval(pg_get_serial_sequence('hd_entries', 'id'), coalesce((select max(id) from hd_entries), 1));",
        "commit;",
    ]
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    with open(sys.argv[1], encoding="utf-8") as f:
        sys.stdout.write(build(json.load(f)))
