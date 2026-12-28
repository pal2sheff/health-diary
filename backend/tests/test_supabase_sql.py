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
        return db.execute(sql, [Jsonb(p) if isinstance(p, dict) else p for p in params]).fetchone()[0]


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
    st = save(db, c, payload("d7", na=["sexual"], values={"f_dryness": 3, "f_libido": 9},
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


def sub(n=1):
    return {"endpoint": f"https://push.example.org/send/{n}-{uuid.uuid4()}",
            "keys": {"p256dh": "B" + "a" * 86, "auth": "c" * 22}}


def test_push_subscribe_and_due(db):
    db.execute("select hd_set_vapid(%s, %s)", ("B" + "x" * 86, "y" * 43))
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    hour = db.execute("select extract(hour from now() at time zone 'UTC')::int").fetchone()[0]
    c = cid()
    # подписка до первой анкеты не создаёт напоминаний
    s1 = sub()
    assert anon(db, "select hd_push_subscribe(%s, %s, %s, %s)", c, s1, hour, "UTC")["subscribed"] is True
    assert anon(db, "select hd_push_status(%s, %s)", c, s1["endpoint"])["hour"] == hour
    assert anon(db, "select hd_push_status(%s, %s)", cid(), s1["endpoint"])["subscribed"] is False
    due = lambda: [i for i in anon(db, "select hd_owner_push_due(%s)", tok)["items"] if i["endpoint"] == s1["endpoint"]]
    assert due() == []
    # участник начал применение 3 дня назад, сегодня не заполнял → напоминание положено
    p = payload()
    p["profile"] = {**PROFILE, "start_date": db.execute("select (current_date - 3)::text").fetchone()[0]}
    db.execute("update hd_push set hour = %s", (hour,))
    st = save(db, c, p)
    db.execute("update hd_entries set filled_at = current_date - 3 where id = %s", (st["entries"][0]["id"],))
    items = due()
    assert len(items) == 1 and items[0]["day"] == 3 and items[0]["sex"] == "female"
    # после отправки повторно сегодня не напоминаем
    anon(db, "select hd_owner_push_done(%s, %s, %s)", tok, [items[0]["id"]], [])
    assert due() == []
    # заполнил анкету сегодня → напоминание не нужно
    db.execute("update hd_push set last_sent = null")
    save(db, c, payload("d3"))
    assert due() == []
    # час ещё не наступил → не напоминаем
    db.execute("delete from hd_entries where filled_at = current_date")
    if hour < 23:
        db.execute("update hd_push set hour = %s", (hour + 1,))
        assert due() == []
    # день 20 — не недельный срок → не напоминаем
    db.execute("update hd_push set hour = 0")
    db.execute("update hd_participants set start_date = current_date - 20 where client_hash = (select client_hash from hd_push limit 1)")
    assert due() == []
    db.execute("update hd_participants set start_date = current_date - 21 where client_hash = (select client_hash from hd_push limit 1)")
    assert len(due()) == 1
    # удаление всей истории удаляет и подписку
    anon(db, "select hd_delete_all(%s, %s)", c, None)
    assert db.execute("select count(*) from hd_push where endpoint = %s", (s1["endpoint"],)).fetchone()[0] == 0
    anon(db, "select hd_owner_logout(%s)", tok)


def test_push_solaris_stops_after_five_weeks(db):
    """Напоминания крема — только первые 5 недель (35 дней); у суппозиториев — до 12 недель."""
    db.execute("select hd_set_vapid(%s, %s)", ("B" + "x" * 86, "y" * 43))
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    c = cid()
    s1 = sub()
    anon(db, "select hd_push_subscribe(%s, %s, %s, %s)", c, s1, 0, "UTC")
    save(db, c, sol())
    due = lambda: [i for i in anon(db, "select hd_owner_push_due(%s)", tok)["items"] if i["endpoint"] == s1["endpoint"]]
    for days, expect in [(14, True), (28, True), (35, True), (42, False), (84, False)]:
        db.execute("update hd_participants set start_date = current_date - %s where client_hash = (select client_hash from hd_push where endpoint = %s)", (days, s1["endpoint"]))
        db.execute("update hd_push set last_sent = null where endpoint = %s", (s1["endpoint"],))
        db.execute("delete from hd_entries where filled_at = current_date")
        got = due()
        assert bool(got) is expect, (days, got)
        if got:
            assert got[0]["sex"] == "solaris" and got[0]["day"] == days
    anon(db, "select hd_delete_all(%s, %s)", c, None)
    anon(db, "select hd_owner_logout(%s)", tok)


def test_push_two_diaries_one_notification(db):
    """Участница в двух исследованиях: одно уведомление на подписку, в нём перечислены оба дневника."""
    db.execute("select hd_set_vapid(%s, %s)", ("B" + "x" * 86, "y" * 43))
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    c = cid()
    s1 = sub()
    anon(db, "select hd_push_subscribe(%s, %s, %s, %s)", c, s1, 0, "UTC")
    save(db, c, payload())
    save(db, c, sol())
    db.execute("update hd_participants set start_date = current_date - 3 where client_hash = (select client_hash from hd_push where endpoint = %s)", (s1["endpoint"],))
    db.execute("delete from hd_entries where filled_at = current_date")
    items = [i for i in anon(db, "select hd_owner_push_due(%s)", tok)["items"] if i["endpoint"] == s1["endpoint"]]
    assert len(items) == 1 and items[0]["sexes"] == ["female", "solaris"] and items[0]["day"] == 3
    anon(db, "select hd_delete_all(%s, %s)", c, None)
    anon(db, "select hd_owner_logout(%s)", tok)


def test_push_validation_and_access(db):
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_push_subscribe(%s, %s, %s, %s)", cid(), {"endpoint": "http://x", "keys": {}}, 20, "UTC")
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_push_subscribe(%s, %s, %s, %s)", cid(), sub(), 25, "UTC")
    c = cid()
    anon(db, "select hd_push_subscribe(%s, %s, %s, %s)", c, sub(), 20, "Not/AZone")
    assert db.execute("select tz from hd_push order by id desc limit 1").fetchone()[0] == "UTC"
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_owner_push_due(%s)", "guess")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select count(*) from hd_push")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_set_vapid(%s, %s)", "B" + "x" * 86, "y" * 43)
    assert anon(db, "select hd_push_key()") == "B" + "x" * 86


def code():
    import secrets
    a = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    return "-".join("".join(secrets.choice(a) for _ in range(4)) for _ in range(4))


def test_rekey_legacy_id(db):
    old, new = cid(), code()
    save(db, old, payload())
    st = anon(db, "select hd_rekey(%s, %s)", old, new)
    assert len(st["entries"]) == 1
    assert anon(db, "select hd_me(%s)", old)["entries"] == []
    assert len(anon(db, "select hd_me(%s)", new)["entries"]) == 1
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_rekey(%s, %s)", cid(), "bad-code")


def test_owner_restore_link_and_merge(db):
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    old_dev, new_dev = code(), code()
    st = save(db, old_dev, payload())                      # исходная анкета на старом телефоне
    pid_old = st["profiles"][0]["id"]
    save(db, old_dev, payload("d1"))
    st_new = save(db, new_dev, payload("d5"))              # после очистки браузера начал заново
    pid_new = st_new["profiles"][0]["id"]
    assert pid_new != pid_old
    # ссылка восстановления
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_owner_restore_link(%s, %s)", "guess", pid_old)
    link = anon(db, "select hd_owner_restore_link(%s, %s)", tok, pid_old)
    info = anon(db, "select hd_restore_info(%s)", link)
    assert info == {"valid": True, "participant": pid_old, "sex": "female", "entries": 2}
    st = anon(db, "select hd_restore_claim(%s, %s)", new_dev, link)
    assert st["restored_sex"] == "female"
    assert [p["id"] for p in st["profiles"]] == [pid_old]   # номер сохранён — более ранний
    assert sorted(e["period"] for e in st["entries"]) == ["baseline", "d1", "d5"]
    assert anon(db, "select hd_me(%s)", old_dev)["entries"] == []   # старое устройство больше не имеет доступа
    assert anon(db, "select hd_restore_info(%s)", link)["valid"] is False
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_restore_claim(%s, %s)", code(), link)  # одноразовая

    # объединение владельцем
    a, b = code(), code()
    pa = save(db, a, payload())["profiles"][0]["id"]
    save(db, b, payload("d3"))
    pb = anon(db, "select hd_me(%s)", b)["profiles"][0]["id"]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_owner_merge(%s, %s, %s)", "guess", pa, pb)
    assert anon(db, "select hd_owner_merge(%s, %s, %s)", tok, pa, pb) == {"kept": pa}
    st = anon(db, "select hd_me(%s)", b)                        # доступ у устройства, заполнявшего последним
    assert [p["id"] for p in st["profiles"]] == [pa] and len(st["entries"]) == 2
    m = save(db, code(), {**payload(), "sex": "male", "data": {"values": {}}})["profiles"][0]["id"]
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_owner_merge(%s, %s, %s)", tok, pa, m)  # разные дневники
    anon(db, "select hd_owner_logout(%s)", tok)


def test_deleted_by_participant_kept_for_owner(db):
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    c = code()
    st = save(db, c, payload())
    pid = st["profiles"][0]["id"]
    e2 = save(db, c, payload("d1"))["entries"][-1]["id"]
    st = anon(db, "select hd_delete_entry(%s, %s)", c, e2)          # удалил одну анкету
    assert len(st["entries"]) == 1
    with pytest.raises(psycopg.errors.RaiseException):
        save(db, c, payload("d1"), e2)                                 # удалённую не исправить
    st = anon(db, "select hd_delete_all(%s, %s)", c, None)           # удалил всю историю
    assert st == {"profiles": [], "entries": []}
    data = anon(db, "select hd_owner_data(%s)", tok)
    p = next(x for x in data["participants"] if x["id"] == pid)
    es = {e["id"]: e for e in data["entries"] if e["participant_id"] == pid}
    assert p["deleted_at"] and len(es) == 2
    assert es[e2]["deleted_kind"] == "entry" and all(e["deleted_at"] for e in es.values())
    # участник может начать дневник заново — это будет новая запись
    st = save(db, c, payload())
    assert st["profiles"][0]["id"] != pid and len(st["entries"]) == 1
    # ссылка владельца возвращает доступ к удалённой истории (анкеты остаются скрытыми у участника)
    link = anon(db, "select hd_owner_restore_link(%s, %s)", tok, pid)
    st = anon(db, "select hd_restore_claim(%s, %s)", code(), link)
    assert st["profiles"][0]["id"] == pid
    anon(db, "select hd_owner_logout(%s)", tok)


def test_one_time_recovery_codes(db):
    old_dev, new_dev = code(), code()
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_recovery_new(%s)", old_dev)          # без анкет кодов нет
    save(db, old_dev, payload())
    save(db, old_dev, payload("d1"))
    codes = anon(db, "select hd_recovery_new(%s)", old_dev)["codes"]
    assert len(codes) == 4 and len(set(codes)) == 4
    import re as _re
    assert all(_re.fullmatch(r"[0-9A-F]{4}(-[0-9A-F]{4}){4}", c) for c in codes)
    info = anon(db, "select hd_recovery_info(%s)", codes[0].lower())
    assert info["valid"] and info["profiles"][0]["entries"] == 2
    st = anon(db, "select hd_recovery_claim(%s, %s)", new_dev, codes[0])
    assert len(st["entries"]) == 2
    assert anon(db, "select hd_me(%s)", old_dev)["entries"] == []    # старое устройство без доступа
    with pytest.raises(psycopg.errors.RaiseException):
        anon(db, "select hd_recovery_claim(%s, %s)", code(), codes[0])   # один код — один вход
    third = code()
    st = anon(db, "select hd_recovery_claim(%s, %s)", third, codes[1])  # оставшиеся коды работают
    assert len(st["entries"]) == 2
    # новые коды отменяют прежние неиспользованные
    fresh = anon(db, "select hd_recovery_new(%s)", third)["codes"]
    assert anon(db, "select hd_recovery_info(%s)", codes[2])["valid"] is False
    assert anon(db, "select hd_recovery_info(%s)", fresh[0])["valid"] is True
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select count(*) from hd_recovery")


def test_owner_hard_delete(db):
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    c = code()
    st = save(db, c, payload())
    pid = st["profiles"][0]["id"]
    e2 = save(db, c, payload("d1"))["entries"][-1]["id"]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_owner_delete_entry(%s, %s)", "guess", e2)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        anon(db, "select hd_owner_delete_participant(%s, %s)", "guess", pid)
    assert anon(db, "select hd_owner_delete_entry(%s, %s)", tok, e2) is True
    assert len(anon(db, "select hd_me(%s)", c)["entries"]) == 1
    assert db.execute("select count(*) from hd_entries where id = %s", (e2,)).fetchone()[0] == 0  # удалено из базы
    assert anon(db, "select hd_owner_delete_participant(%s, %s)", tok, pid) is True
    assert anon(db, "select hd_me(%s)", c) == {"profiles": [], "entries": []}
    assert db.execute("select count(*) from hd_participants where id = %s", (pid,)).fetchone()[0] == 0
    # удаление последней анкеты удаляет и участника
    c2 = code()
    st = save(db, c2, payload())
    anon(db, "select hd_owner_delete_entry(%s, %s)", tok, st["entries"][0]["id"])
    assert db.execute("select count(*) from hd_participants where id = %s", (st["profiles"][0]["id"],)).fetchone()[0] == 0
    anon(db, "select hd_owner_logout(%s)", tok)


# ---------------------------------------------------------------- дневник «Крем SOLARIS»
SOL_PROFILE = {"age_group": "40-44", "start_date": "2026-01-10",
               "fields": {"skin_type": "dry", "conditions": ["melasma", "acne"], "allergy": "no"}}


def sol(period="baseline", **data):
    d = {"values": {"s_dryness": 6, "s_hydration": 4}, "na": [], "choices": {"outdoor": "lt1"}}
    d.update(data)
    return {"sex": "solaris", "profile": SOL_PROFILE, "period": period, "data": d}


def test_solaris_profile_choices_and_state(db):
    c = cid()
    st = save(db, c, sol())
    prof = st["profiles"][0]
    assert prof["sex"] == "solaris" and prof["profile"] == {"skin_type": "dry", "conditions": ["acne", "melasma"], "allergy": "no"}
    e = st["entries"][0]["data"]
    assert e["choices"] == {"outdoor": "lt1"} and "supp_count" not in e and "menstrual_status" not in e
    p = sol("w5", choices={"applied": "yes", "zones": ["neck", "face"], "continue": "yes", "likes": "Хорошая текстура"},
            reactions=["c_redness"], overall="moderate", values={"s_texture": 8, "s_sunburn": 2})
    st = save(db, c, p)
    e2 = st["entries"][-1]["data"]
    assert e2["choices"]["zones"] == ["face", "neck"] and e2["choices"]["likes"] == "Хорошая текстура" and e2["reactions"] == ["c_redness"]
    # дневник суппозиториев сохраняет число свечей, крем — нет
    st = save(db, c, payload("d3", supp_count=2))
    assert st["entries"][-1]["data"]["supp_count"] == 2


@pytest.mark.parametrize("bad", [
    sol(choices={"applied": "maybe"}),
    sol(choices={"zones": "face"}),
    sol(choices={"unknown": "x"}),
    sol("w6"),
    sol(values={"f_dryness": 3}),
    sol("d1", reactions=["headache"]),
    {**sol(), "profile": {**SOL_PROFILE, "fields": {"skin_type": "scaly"}}},
    {**sol(), "profile": {**SOL_PROFILE, "fields": {"conditions": "acne"}}},
    {**sol(), "sex": "pirate"},
])
def test_solaris_validation(db, bad):
    with pytest.raises(psycopg.errors.RaiseException):
        save(db, cid(), bad)


def test_solaris_owner_data_and_push_schedule(db):
    c = cid()
    save(db, c, sol())
    tok = anon(db, "select hd_owner_activate(%s)", "owner-code-for-tests")["token"]
    parts = anon(db, "select hd_owner_data(%s)", tok)["participants"]
    mine = [p for p in parts if p["sex"] == "solaris"]
    assert mine and mine[-1]["profile"]["skin_type"] == "dry"
    # напоминания крема заканчиваются на 35-й день (5 недель), у суппозиториев — на 84-м
    from datetime import date, timedelta
    days = db.execute("select count(*) from hd_lists where kind = 'lastday' and sex = 'solaris' and id = '35'").fetchone()[0]
    assert days == 1
