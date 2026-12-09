"""Проверка supabase/setup.sql на локальном PostgreSQL.

Запускается, если задан HD_PG_DSN (пустая тестовая база, у пользователя есть право
создавать роли). Все вызовы выполняются от имени роли anon, как из браузера.
"""
import os
import uuid
from pathlib import Path

import pytest

psycopg = pytest.importorskip("psycopg")
from psycopg.types.json import Jsonb  # noqa: E402

DSN = os.environ.get("HD_PG_DSN")
pytestmark = pytest.mark.skipif(not DSN, reason="HD_PG_DSN не задан")
SQL = (Path(__file__).resolve().parents[2] / "supabase" / "setup.sql").read_text("utf-8")


@pytest.fixture(scope="module")
def db():
    con = psycopg.connect(DSN, autocommit=True)
    con.execute("""do $$ begin
        if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      end $$""")
    con.execute("grant usage on schema public to anon")
    con.execute("drop table if exists hd_entries, hd_participants, hd_owner_tokens, hd_owner_attempts, hd_config cascade")
    con.execute(SQL)
    con.execute(SQL)  # повторный запуск безопасен
    con.execute("select hd_set_owner_code('owner-code-for-tests')")
    yield con
    con.close()


def anon(db, sql, *params):
    with db.transaction():
        db.execute("set local role anon")
        return db.execute(sql, [Jsonb(p) if isinstance(p, (dict, list)) else p for p in params]).fetchone()[0]


def cid():
    return str(uuid.uuid4())


PROFILE = {"age_group": "35-39", "start_date": "2026-01-10", "cycle_day_at_start": 5}


def payload(period="baseline", **data):
    d = {"values": {"f_dryness": 7, "f_burning": 0, "f_libido": None}, "na": [], "menstrual_status": "regular"}
    d.update(data)
    return {"sex": "female", "profile": PROFILE, "period": period, "data": d}


def save(db, c, p, eid=None):
    return anon(db, "select hd_save(%s, %s, %s)", c, p, eid)


def test_tables_closed_for_browser(db):
    for t in ["hd_entries", "hd_participants", "hd_config", "hd_owner_tokens"]:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            anon(db, f"select count(*) from {t}")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_set_owner_code('hacker-code-123456')")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_new_owner_code()")


def test_save_isolation_and_values(db):
    c = cid()
    st = save(db, c, payload())
    assert st["profiles"][0]["start_date"] == "2026-01-10"
    e = st["entries"][0]
    assert e["data"]["values"] == {"f_dryness": 7, "f_burning": 0}  # null не превращается в 0
    assert "overall" not in e["data"]
    assert anon(db, "select hd_me(%s)", cid()) == {"profiles": [], "entries": []}
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_delete_entry(%s, %s)", cid(), e["id"])
    st = save(db, c, payload("w1", na=["sexual"], values={"f_dryness": 3, "f_libido": 9},
                             reactions=["irritation"], overall="moderate", supp_count=7), None)
    d = st["entries"][-1]["data"]
    assert d["values"] == {"f_dryness": 3} and d["na"] == ["sexual"] and d["overall"] == "moderate"


@pytest.mark.parametrize("bad", [
    {"values": {"f_dryness": 11}}, {"values": {"f_dryness": 2.5}}, {"values": {"f_dryness": "5"}},
    {"values": {"m_libido": 5}}, {"na": ["symptoms"]}, {"menstrual_status": "x"},
])
def test_validation(db, bad):
    with pytest.raises(psycopg.errors.RaiseException):
        save(db, cid(), payload(**bad))


def test_validation_profile_and_client(db):
    p = payload()
    p["profile"] = {**PROFILE, "age_group": "17"}
    with pytest.raises(psycopg.errors.RaiseException):
        save(db, cid(), p)
    with pytest.raises(psycopg.errors.RaiseException):
        save(db, "short", payload())


def test_male_and_update_delete(db):
    c = cid()
    p = {"sex": "male", "profile": {"age_group": "60-64", "start_date": "2026-01-01"}, "period": "w4",
         "data": {"values": {"m_nocturia": 3}, "bp_sys": 135, "bp_dia": 85, "reactions": ["headache"], "menstrual_status": "regular"}}
    st = save(db, c, p)
    e = st["entries"][0]
    assert e["data"]["bp_sys"] == 135 and "menstrual_status" not in e["data"]
    p["data"]["values"]["m_nocturia"] = 1
    st = save(db, c, p, e["id"])
    assert st["entries"][0]["data"]["values"]["m_nocturia"] == 1 and st["saved_id"] == e["id"]
    with pytest.raises(psycopg.errors.RaiseException):
        save(db, cid(), p, e["id"])  # чужую запись менять нельзя
    assert anon(db, "select hd_delete_all(%s, %s)", c, None) == {"profiles": [], "entries": []}


def test_owner(db):
    save(db, cid(), payload())
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_owner_data(%s)", "guess")
    assert anon(db, "select hd_owner_check(%s)", "guess") is False
    assert "error" in anon(db, "select hd_owner_activate(%s)", "wrong")
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    assert anon(db, "select hd_owner_check(%s)", tok) is True
    data = anon(db, "select hd_owner_data(%s)", tok)
    assert data["participants"] and "client_hash" not in data["participants"][0]
    backup = anon(db, "select hd_owner_backup(%s)", tok)
    assert backup["pepper"] and "client_hash" in backup["participants"][0]
    anon(db, "select hd_owner_logout(%s)", tok)
    assert anon(db, "select hd_owner_check(%s)", tok) is False


def test_owner_bruteforce_limit(db):
    db.execute("delete from hd_owner_attempts")
    for _ in range(10):
        anon(db, "select hd_owner_activate(%s)", "nope")
    r = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")
    assert "Слишком много" in r["error"]
    db.execute("delete from hd_owner_attempts")
