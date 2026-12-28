"""Дневник исследования — серверная часть (FastAPI + SQLite).

Запуск для разработки:
    uvicorn backend.app:app --reload

Все настройки задаются переменными окружения (см. README.md и .env.example).
Секреты в репозитории не хранятся.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

log = logging.getLogger("health-diary")

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = Path(os.getenv("FRONTEND_DIR", ROOT / "frontend"))
DB_PATH = Path(os.getenv("DB_PATH", ROOT / "data" / "diary.sqlite3"))
BACKUP_DIR = Path(os.getenv("BACKUP_DIR", ROOT / "data" / "backups"))
BACKUP_KEEP = int(os.getenv("BACKUP_KEEP", "30"))
BACKUP_INTERVAL_HOURS = float(os.getenv("BACKUP_INTERVAL_HOURS", "24"))
OWNER_CODE = os.getenv("OWNER_ACTIVATION_CODE", "")
ID_PEPPER = os.getenv("ID_PEPPER", "")

SCHEMA: dict[str, Any] = json.loads((FRONTEND_DIR / "schema.json").read_text("utf-8"))
AGE_GROUPS = {a["id"] for a in SCHEMA["ageGroups"]}
PERIODS = {p["id"] for p in SCHEMA["periods"]}
MENSTRUAL = {m["id"] for m in SCHEMA["menstrualStatus"]}
OVERALL = {o["id"] for o in SCHEMA["overall"]}
SEXES = set(SCHEMA["diaries"].keys())

CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9-]{16,64}$")
CODE_RE = re.compile(r"^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$")  # код восстановления
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_TEXT = 1000


# ---------------------------------------------------------------- база данных
def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con


@contextmanager
def db():
    con = connect()
    try:
        yield con
        con.commit()
    finally:
        con.close()


def init_db() -> None:
    with db() as con:
        con.execute("PRAGMA journal_mode = WAL")
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS participants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                client_hash TEXT NOT NULL,
                sex TEXT NOT NULL,
                age_group TEXT NOT NULL,
                start_date TEXT NOT NULL,
                cycle_day_at_start INTEGER,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (client_hash, sex)
            );
            CREATE TABLE IF NOT EXISTS entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                participant_id INTEGER NOT NULL
                    REFERENCES participants(id) ON DELETE CASCADE,
                period TEXT NOT NULL,
                filled_at TEXT NOT NULL,
                data TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_entries_participant ON entries(participant_id);
            -- сроки первой версии: 1 и 2 недели стали 7-м и 14-м днём
            UPDATE entries SET period = 'd7' WHERE period = 'w1';
            UPDATE entries SET period = 'd14' WHERE period = 'w2';
            CREATE TABLE IF NOT EXISTS recovery_codes (
                code_hash TEXT PRIMARY KEY,
                client_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                used_at TEXT
            );
            CREATE TABLE IF NOT EXISTS restore_tokens (
                token_hash TEXT PRIMARY KEY,
                participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
                expires_at TEXT NOT NULL,
                used_at TEXT
            );
            CREATE TABLE IF NOT EXISTS owner_tokens (
                token_hash TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                last_used_at TEXT
            );
            """
        )
        # удалённое участником скрывается у него, но сохраняется у владельца
        for table, col in [("entries", "deleted_at"), ("entries", "deleted_kind"), ("participants", "deleted_at"),
                           ("participants", "profile")]:
            cols = {r["name"] for r in con.execute(f"PRAGMA table_info({table})")}
            if col not in cols:
                con.execute(f"ALTER TABLE {table} ADD COLUMN {col} TEXT")


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


# ------------------------------------------------------- резервное копирование
def backup_once() -> Path | None:
    if not DB_PATH.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    target = BACKUP_DIR / f"diary-{stamp}.sqlite3"
    src = connect()
    dst = sqlite3.connect(target)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    backups = sorted(BACKUP_DIR.glob("diary-*.sqlite3"))
    for old in backups[:-BACKUP_KEEP] if BACKUP_KEEP > 0 else []:
        old.unlink(missing_ok=True)
    log.info("Резервная копия создана: %s", target)
    return target


def _backup_loop(stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            backup_once()
        except Exception:  # резервное копирование не должно ронять сервер
            log.exception("Ошибка резервного копирования")
        stop.wait(BACKUP_INTERVAL_HOURS * 3600)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    stop = threading.Event()
    if BACKUP_INTERVAL_HOURS > 0:
        threading.Thread(target=_backup_loop, args=(stop,), daemon=True).start()
    yield
    stop.set()


app = FastAPI(title="Дневник исследования", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
        "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    )
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


# ------------------------------------------------------------------- проверки
def bad(msg: str, code: int = 400):
    raise HTTPException(status_code=code, detail=msg)


def client_hash(client_id: str | None) -> str:
    if not client_id or not CLIENT_ID_RE.match(client_id):
        bad("Не удалось определить браузер. Обновите страницу.", 401)
    return hashlib.sha256((ID_PEPPER + client_id).encode()).hexdigest()


def parse_date(value: Any, field: str) -> dt.date:
    if not isinstance(value, str) or not DATE_RE.match(value):
        bad(f"Некорректная дата: {field}")
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        bad(f"Некорректная дата: {field}")


def opt_int(value: Any, field: str, lo: int, hi: int) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not lo <= value <= hi:
        bad(f"Значение вне допустимого диапазона: {field}")
    return value


def opt_text(value: Any, field: str) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        bad(f"Некорректный текст: {field}")
    return value.strip()[:MAX_TEXT]


def validate_fields(sex: str, scope: str, raw: Any) -> dict:
    """Ответы на вопросы с вариантами (профиль участницы и поля записи): значения только из схемы."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        bad("Некорректные ответы")
    diary = SCHEMA["diaries"][sex]
    defs = {f["id"]: f for f in diary.get("profileFields" if scope == "profile" else "fields", [])}
    out: dict[str, Any] = {}
    for key, val in raw.items():
        f = defs.get(key)
        if f is None:
            bad(f"Неизвестный вопрос: {key}")
        if val is None or val == "" or val == []:
            continue
        allowed = {o["id"] for o in f.get("options", [])}
        if f["type"] == "text":
            text = opt_text(val, f["label"])
            if text:
                out[key] = text
        elif f["type"] == "single":
            if not isinstance(val, str) or val not in allowed:
                bad(f"Некорректный ответ: {key}")
            out[key] = val
        else:
            if not isinstance(val, list) or len(val) > 20 or not all(isinstance(x, str) and x in allowed for x in val):
                bad(f"Некорректный ответ: {key}")
            out[key] = sorted(set(val))
    return out


def validate_profile(sex: str, p: Any) -> dict:
    if not isinstance(p, dict):
        bad("Не заполнены исходные данные")
    if p.get("age_group") not in AGE_GROUPS:
        bad("Выберите возрастную группу")
    start = parse_date(p.get("start_date"), "дата начала применения")
    today = dt.date.today()
    if not (today - dt.timedelta(days=3650) <= start <= today + dt.timedelta(days=90)):
        bad("Проверьте дату начала применения")
    cycle = opt_int(p.get("cycle_day_at_start"), "день цикла", 1, 90) if sex == "female" else None
    return {"age_group": p["age_group"], "start_date": start.isoformat(), "cycle_day_at_start": cycle,
            "fields": validate_fields(sex, "profile", p.get("fields"))}


def validate_data(sex: str, period: str, d: Any) -> dict:
    if not isinstance(d, dict):
        bad("Некорректные данные анкеты")
    diary = SCHEMA["diaries"][sex]
    items = {i["id"]: i for s in diary["sections"] for i in s["items"]}
    na_allowed = {s["id"] for s in diary["sections"] if s.get("na")}

    na = d.get("na") or []
    if not isinstance(na, list) or not set(na) <= na_allowed:
        bad("Некорректная отметка «Не применимо»")
    na_sections = sorted(set(na))
    na_items = {i["id"] for s in diary["sections"] if s["id"] in na_sections for i in s["items"]}

    values_in = d.get("values") or {}
    if not isinstance(values_in, dict):
        bad("Некорректные оценки")
    values: dict[str, int] = {}
    for key, val in values_in.items():
        item = items.get(key)
        if item is None:
            bad(f"Неизвестный показатель: {key}")
        if val is None or key in na_items:
            continue  # незаполненное значение не превращается в ноль
        hi = 10 if item["type"] == "scale" else item.get("max", 100)
        values[key] = opt_int(val, item["label"], 0, hi)

    out: dict[str, Any] = {"values": values, "na": na_sections}
    if diary.get("fields"):
        out["choices"] = validate_fields(sex, "entry", d.get("choices"))

    if sex == "female":
        ms = d.get("menstrual_status")
        if ms not in MENSTRUAL and ms is not None:
            bad("Некорректный менструальный статус")
        out["menstrual_status"] = ms
        out["cycle_day"] = None if ms == "menopause" else opt_int(d.get("cycle_day"), "день цикла", 1, 90)

    if period != "baseline":
        tol = diary["tolerability"]
        if tol.get("count"):
            out["supp_count"] = opt_int(d.get("supp_count"), tol["count"]["label"], 0, tol["count"]["max"])
        if tol.get("bloodPressure"):
            out["bp_sys"] = opt_int(d.get("bp_sys"), "систолическое давление", 60, 260)
            out["bp_dia"] = opt_int(d.get("bp_dia"), "диастолическое давление", 30, 160)
        allowed = {r["id"] for r in tol["reactions"]}
        reactions = d.get("reactions") or []
        if not isinstance(reactions, list) or not set(reactions) <= allowed:
            bad("Некорректный список нежелательных реакций")
        out["reactions"] = sorted(set(reactions))
        out["other_reactions"] = opt_text(d.get("other_reactions"), "другие реакции")
        ov = d.get("overall")
        if ov is not None and ov not in OVERALL:
            bad("Некорректная общая оценка")
        out["overall"] = ov
    out["notes"] = opt_text(d.get("notes"), "замечания")
    return out


def validate_entry(payload: Any, sex: str | None = None) -> dict:
    if not isinstance(payload, dict):
        bad("Некорректный запрос")
    sex = sex or payload.get("sex")
    if sex not in SEXES:
        bad("Не выбран тип дневника")
    period = payload.get("period")
    if period not in PERIODS:
        bad("Выберите период заполнения")
    own_periods = SCHEMA["diaries"][sex].get("periods")
    if own_periods and period not in own_periods:
        bad("Этот срок не предусмотрен для выбранного дневника")
    return {
        "sex": sex,
        "period": period,
        "profile": validate_profile(sex, payload.get("profile")),
        "data": validate_data(sex, period, payload.get("data")),
        "filled_at": payload.get("filled_at"),
    }


def fill_date(value: Any) -> str:
    """Дата заполнения фиксируется автоматически (локальная дата устройства, ±1 день от сервера)."""
    today = dt.date.today()
    try:
        d = dt.date.fromisoformat(value) if isinstance(value, str) and DATE_RE.match(value) else today
    except ValueError:
        d = today
    if abs((d - today).days) > 1:
        d = today
    return d.isoformat()


# -------------------------------------------------------------- сериализация
def entry_out(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "participant_id": row["participant_id"],
        "period": row["period"],
        "filled_at": row["filled_at"],
        "data": json.loads(row["data"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "deleted_at": row["deleted_at"],
        "deleted_kind": row["deleted_kind"],
    }


def profile_out(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "sex": row["sex"],
        "age_group": row["age_group"],
        "start_date": row["start_date"],
        "cycle_day_at_start": row["cycle_day_at_start"],
        "profile": json.loads(row["profile"]) if row["profile"] else None,
        "deleted_at": row["deleted_at"],
    }


def upsert_participant(con: sqlite3.Connection, chash: str, sex: str, profile: dict) -> int:
    ts = now_iso()
    prof_json = json.dumps(profile["fields"], ensure_ascii=False) if profile.get("fields") else None
    row = con.execute(
        "SELECT id FROM participants WHERE client_hash = ? AND sex = ?", (chash, sex)
    ).fetchone()
    if row:
        con.execute(
            "UPDATE participants SET age_group = ?, start_date = ?, cycle_day_at_start = ?, profile = ?, updated_at = ? WHERE id = ?",
            (profile["age_group"], profile["start_date"], profile["cycle_day_at_start"], prof_json, ts, row["id"]),
        )
        return row["id"]
    cur = con.execute(
        "INSERT INTO participants (client_hash, sex, age_group, start_date, cycle_day_at_start, profile, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (chash, sex, profile["age_group"], profile["start_date"], profile["cycle_day_at_start"], prof_json, ts, ts),
    )
    return cur.lastrowid


def my_state(con: sqlite3.Connection, chash: str) -> dict:
    profiles = con.execute("SELECT * FROM participants WHERE client_hash = ? ORDER BY id", (chash,)).fetchall()
    ids = [p["id"] for p in profiles]
    entries = []
    if ids:
        marks = ",".join("?" * len(ids))
        entries = con.execute(
            f"SELECT * FROM entries WHERE participant_id IN ({marks}) AND deleted_at IS NULL ORDER BY filled_at, id", ids
        ).fetchall()
    sex_by_pid = {p["id"]: p["sex"] for p in profiles}
    out_entries = []
    for e in entries:
        item = entry_out(e)
        item["sex"] = sex_by_pid[e["participant_id"]]
        out_entries.append(item)
    return {"profiles": [profile_out(p) for p in profiles], "entries": out_entries}


def own_entry(con: sqlite3.Connection, chash: str, entry_id: int) -> sqlite3.Row:
    row = con.execute(
        "SELECT e.*, p.sex FROM entries e JOIN participants p ON p.id = e.participant_id"
        " WHERE e.id = ? AND p.client_hash = ? AND e.deleted_at IS NULL",
        (entry_id, chash),
    ).fetchone()
    if not row:
        bad("Запись не найдена", 404)
    return row


# ------------------------------------------------------------- API участника
@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/me")
def get_me(x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        return my_state(con, chash)


@app.post("/api/entries")
def create_entry(payload: dict = Body(...), x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    e = validate_entry(payload)
    ts = now_iso()
    with db() as con:
        pid = upsert_participant(con, chash, e["sex"], e["profile"])
        cur = con.execute(
            "INSERT INTO entries (participant_id, period, filled_at, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (pid, e["period"], fill_date(e["filled_at"]), json.dumps(e["data"], ensure_ascii=False), ts, ts),
        )
        state = my_state(con, chash)
        state["saved_id"] = cur.lastrowid
        return state


@app.put("/api/entries/{entry_id}")
def update_entry(entry_id: int, payload: dict = Body(...), x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        row = own_entry(con, chash, entry_id)
        e = validate_entry(payload, sex=row["sex"])
        upsert_participant(con, chash, row["sex"], e["profile"])
        con.execute(
            "UPDATE entries SET period = ?, data = ?, updated_at = ? WHERE id = ?",
            (e["period"], json.dumps(e["data"], ensure_ascii=False), now_iso(), entry_id),
        )
        state = my_state(con, chash)
        state["saved_id"] = entry_id
        return state


def detach(con: sqlite3.Connection, pid: int) -> None:
    """История исчезает у участника, но анкеты остаются у владельца с пометкой «удалено участником»."""
    ts = now_iso()
    con.execute("UPDATE entries SET deleted_at = ?, deleted_kind = 'all' WHERE participant_id = ? AND deleted_at IS NULL",
                (ts, pid))
    con.execute("UPDATE participants SET client_hash = 'deleted:' || id, deleted_at = ?, updated_at = ? WHERE id = ?",
                (ts, ts, pid))


@app.delete("/api/entries/{entry_id}")
def delete_entry(entry_id: int, x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        row = own_entry(con, chash, entry_id)
        con.execute("UPDATE entries SET deleted_at = ?, deleted_kind = 'entry' WHERE id = ?", (now_iso(), entry_id))
        left = con.execute("SELECT COUNT(*) FROM entries WHERE participant_id = ? AND deleted_at IS NULL",
                           (row["participant_id"],)).fetchone()[0]
        if left == 0:
            detach(con, row["participant_id"])
        return my_state(con, chash)


@app.delete("/api/me")
def delete_me(sex: str | None = None, x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        if sex:
            if sex not in SEXES:
                bad("Неизвестный тип дневника")
        rows = con.execute("SELECT id FROM participants WHERE client_hash = ? AND (? IS NULL OR sex = ?)",
                           (chash, sex, sex)).fetchall()
        for r in rows:
            detach(con, r["id"])
        if not con.execute("SELECT 1 FROM participants WHERE client_hash = ?", (chash,)).fetchone():
            con.execute("DELETE FROM recovery_codes WHERE client_hash = ?", (chash,))
        return my_state(con, chash)


# ------------------------------------------------------ восстановление истории
def merge(con: sqlite3.Connection, keep: int, drop: int, chash: str) -> None:
    """Объединяет записи одного человека в более раннюю; доступ получает устройство chash."""
    if keep != drop:
        con.execute("UPDATE entries SET participant_id = ? WHERE participant_id = ?", (keep, drop))
        con.execute("DELETE FROM participants WHERE id = ?", (drop,))
    con.execute("UPDATE participants SET client_hash = ?, deleted_at = NULL, updated_at = ? WHERE id = ?",
                (chash, now_iso(), keep))


@app.post("/api/rekey")
def rekey(payload: dict = Body(...), x_client_id: str | None = Header(default=None)):
    old = client_hash(x_client_id)
    new_id = payload.get("new") if isinstance(payload, dict) else None
    if not isinstance(new_id, str) or not CODE_RE.match(new_id):
        bad("Некорректный код")
    new = client_hash(new_id)
    with db() as con:
        if con.execute("SELECT 1 FROM participants WHERE client_hash = ?", (new,)).fetchone():
            bad("Код уже используется")
        con.execute("UPDATE participants SET client_hash = ? WHERE client_hash = ?", (new, old))
        return my_state(con, new)


def _restore_row(con: sqlite3.Connection, token: str):
    return con.execute(
        "SELECT r.participant_id, p.sex FROM restore_tokens r JOIN participants p ON p.id = r.participant_id"
        " WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ?",
        (token_hash(token), now_iso()),
    ).fetchone()


@app.get("/api/restore/{token}")
def restore_info(token: str):
    with db() as con:
        row = _restore_row(con, token)
        if not row:
            return {"valid": False}
        n = con.execute("SELECT COUNT(*) FROM entries WHERE participant_id = ?", (row["participant_id"],)).fetchone()[0]
        return {"valid": True, "participant": row["participant_id"], "sex": row["sex"], "entries": n}


@app.post("/api/restore/{token}")
def restore_claim(token: str, x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        row = _restore_row(con, token)
        if not row:
            bad("Ссылка восстановления недействительна или уже использована")
        pid, sex = row["participant_id"], row["sex"]
        other = con.execute(
            "SELECT id FROM participants WHERE client_hash = ? AND sex = ? AND id <> ?", (chash, sex, pid)
        ).fetchone()
        if other:
            merge(con, min(pid, other["id"]), max(pid, other["id"]), chash)
        else:
            merge(con, pid, pid, chash)
        con.execute("UPDATE restore_tokens SET used_at = ? WHERE token_hash = ?", (now_iso(), token_hash(token)))
        state = my_state(con, chash)
        state["restored_sex"] = sex
        return state


# ---------------------------------------------- одноразовые коды из памятки
def _norm_code(code: str) -> str:
    return (code or "").strip().upper()


@app.post("/api/recovery")
def recovery_new(x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        if not con.execute("SELECT 1 FROM participants WHERE client_hash = ?", (chash,)).fetchone():
            bad("Сначала заполните хотя бы одну анкету")
        con.execute("DELETE FROM recovery_codes WHERE client_hash = ? AND used_at IS NULL", (chash,))
        codes = []
        for _ in range(4):
            raw = secrets.token_hex(10).upper()
            c = "-".join(raw[i:i + 4] for i in range(0, 20, 4))
            con.execute("INSERT INTO recovery_codes (code_hash, client_hash, created_at) VALUES (?, ?, ?)",
                        (token_hash(c), chash, now_iso()))
            codes.append(c)
    return {"codes": codes}


def _recovery_row(con: sqlite3.Connection, code: str):
    return con.execute("SELECT client_hash FROM recovery_codes WHERE code_hash = ? AND used_at IS NULL",
                       (token_hash(_norm_code(code)),)).fetchone()


@app.get("/api/recovery/{code}")
def recovery_info(code: str):
    with db() as con:
        row = _recovery_row(con, code)
        if not row:
            return {"valid": False}
        profiles = [
            {"sex": p["sex"], "entries": con.execute(
                "SELECT COUNT(*) FROM entries WHERE participant_id = ? AND deleted_at IS NULL", (p["id"],)).fetchone()[0]}
            for p in con.execute("SELECT id, sex FROM participants WHERE client_hash = ?", (row["client_hash"],))
        ]
        return {"valid": True, "profiles": profiles}


@app.post("/api/recovery/{code}")
def recovery_claim(code: str, x_client_id: str | None = Header(default=None)):
    chash = client_hash(x_client_id)
    with db() as con:
        row = _recovery_row(con, code)
        if not row:
            bad("Код недействителен или уже использован")
        old = row["client_hash"]
        if old != chash:
            for p in con.execute("SELECT id, sex FROM participants WHERE client_hash = ?", (old,)).fetchall():
                other = con.execute("SELECT id FROM participants WHERE client_hash = ? AND sex = ?",
                                    (chash, p["sex"])).fetchone()
                if other:
                    merge(con, min(p["id"], other["id"]), max(p["id"], other["id"]), chash)
                else:
                    merge(con, p["id"], p["id"], chash)
            con.execute("UPDATE recovery_codes SET client_hash = ? WHERE client_hash = ?", (chash, old))
        con.execute("UPDATE recovery_codes SET used_at = ? WHERE code_hash = ?", (now_iso(), token_hash(_norm_code(code))))
        return my_state(con, chash)


# --------------------------------------------------------------- владелец
_failed: dict[str, deque] = defaultdict(deque)
_failed_lock = threading.Lock()
MAX_FAILS, FAIL_WINDOW = 5, 15 * 60


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def require_owner(token: str | None) -> None:
    if not token or len(token) > 200:
        bad("Доступ запрещён", 403)
    with db() as con:
        row = con.execute("SELECT token_hash FROM owner_tokens WHERE token_hash = ?", (token_hash(token),)).fetchone()
        if not row:
            bad("Доступ запрещён", 403)
        con.execute("UPDATE owner_tokens SET last_used_at = ? WHERE token_hash = ?", (now_iso(), row["token_hash"]))


@app.post("/api/owner/activate")
def owner_activate(request: Request, payload: dict = Body(...)):
    if not OWNER_CODE:
        bad("Режим владельца не настроен на сервере", 403)
    ip = request.client.host if request.client else "?"
    with _failed_lock:
        q = _failed[ip]
        while q and q[0] < time.time() - FAIL_WINDOW:
            q.popleft()
        if len(q) >= MAX_FAILS:
            bad("Слишком много попыток. Повторите через 15 минут.", 429)
    code = payload.get("code") if isinstance(payload, dict) else None
    if not isinstance(code, str) or not hmac.compare_digest(code.strip().encode(), OWNER_CODE.encode()):
        with _failed_lock:
            _failed[ip].append(time.time())
        bad("Неверный код активации", 403)
    token = secrets.token_urlsafe(32)
    with db() as con:
        con.execute("INSERT INTO owner_tokens (token_hash, created_at) VALUES (?, ?)", (token_hash(token), now_iso()))
    return {"token": token}


@app.get("/api/owner/check")
def owner_check(x_owner_token: str | None = Header(default=None)):
    require_owner(x_owner_token)
    return {"owner": True}


@app.post("/api/owner/logout")
def owner_logout(x_owner_token: str | None = Header(default=None)):
    require_owner(x_owner_token)
    with db() as con:
        con.execute("DELETE FROM owner_tokens WHERE token_hash = ?", (token_hash(x_owner_token),))
    return {"owner": False}


@app.get("/api/owner/data")
def owner_data(x_owner_token: str | None = Header(default=None)):
    """Обезличенные данные всех участников: без технических идентификаторов браузеров."""
    require_owner(x_owner_token)
    with db() as con:
        participants = [profile_out(p) for p in con.execute("SELECT * FROM participants ORDER BY id")]
        entries = [entry_out(e) for e in con.execute("SELECT * FROM entries ORDER BY participant_id, filled_at, id")]
    return {"participants": participants, "entries": entries}


@app.post("/api/owner/restore-link")
def owner_restore_link(payload: dict = Body(...), x_owner_token: str | None = Header(default=None)):
    require_owner(x_owner_token)
    pid = payload.get("participant_id") if isinstance(payload, dict) else None
    with db() as con:
        if not isinstance(pid, int) or not con.execute("SELECT 1 FROM participants WHERE id = ?", (pid,)).fetchone():
            bad("Участник не найден")
        con.execute("DELETE FROM restore_tokens WHERE participant_id = ? AND used_at IS NULL", (pid,))
        tok = secrets.token_hex(32)
        expires = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=14)).replace(microsecond=0).isoformat()
        con.execute("INSERT INTO restore_tokens (token_hash, participant_id, expires_at) VALUES (?, ?, ?)",
                    (token_hash(tok), pid, expires))
    return {"token": tok}


@app.delete("/api/owner/entries/{entry_id}")
def owner_delete_entry(entry_id: int, x_owner_token: str | None = Header(default=None)):
    """Окончательно удалить анкету (например, тестовую). Пустой участник удаляется целиком."""
    require_owner(x_owner_token)
    with db() as con:
        row = con.execute("SELECT participant_id FROM entries WHERE id = ?", (entry_id,)).fetchone()
        if not row:
            bad("Анкета не найдена", 404)
        con.execute("DELETE FROM entries WHERE id = ?", (entry_id,))
        if not con.execute("SELECT 1 FROM entries WHERE participant_id = ?", (row["participant_id"],)).fetchone():
            _delete_participant(con, row["participant_id"])
    return {"ok": True}


@app.delete("/api/owner/participants/{pid}")
def owner_delete_participant(pid: int, x_owner_token: str | None = Header(default=None)):
    """Окончательно удалить участника со всеми анкетами (например, тестового)."""
    require_owner(x_owner_token)
    with db() as con:
        if not _delete_participant(con, pid):
            bad("Участник не найден", 404)
    return {"ok": True}


def _delete_participant(con: sqlite3.Connection, pid: int) -> bool:
    row = con.execute("SELECT client_hash FROM participants WHERE id = ?", (pid,)).fetchone()
    if not row:
        return False
    con.execute("DELETE FROM participants WHERE id = ?", (pid,))
    if not con.execute("SELECT 1 FROM participants WHERE client_hash = ?", (row["client_hash"],)).fetchone():
        con.execute("DELETE FROM recovery_codes WHERE client_hash = ?", (row["client_hash"],))
    return True


@app.post("/api/owner/merge")
def owner_merge(payload: dict = Body(...), x_owner_token: str | None = Header(default=None)):
    require_owner(x_owner_token)
    a, b = (payload.get("a"), payload.get("b")) if isinstance(payload, dict) else (None, None)
    with db() as con:
        rows = con.execute("SELECT id, sex, client_hash FROM participants WHERE id IN (?, ?)", (a, b)).fetchall()
        if a == b or len(rows) != 2:
            bad("Выберите двух разных участников")
        if rows[0]["sex"] != rows[1]["sex"]:
            bad("Объединять можно только дневники одного типа")
        active = con.execute(
            "SELECT p.client_hash FROM participants p LEFT JOIN entries e ON e.participant_id = p.id"
            " WHERE p.id IN (?, ?) GROUP BY p.id ORDER BY MAX(e.created_at) DESC, MAX(e.id) DESC LIMIT 1", (a, b)
        ).fetchone()["client_hash"]
        merge(con, min(a, b), max(a, b), active)
    return {"kept": min(a, b)}


@app.exception_handler(HTTPException)
async def http_error(_request: Request, exc: HTTPException):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)


# Статические файлы интерфейса (подключаются последними).
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
