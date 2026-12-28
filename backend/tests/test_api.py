import importlib
import os
import sqlite3
import uuid

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "t.sqlite3"))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setenv("OWNER_ACTIVATION_CODE", "test-owner-code")
    monkeypatch.setenv("BACKUP_INTERVAL_HOURS", "0")
    import backend.app as srv
    importlib.reload(srv)
    with TestClient(srv.app) as c:
        c.srv = srv
        yield c


def hdr():
    return {"X-Client-Id": str(uuid.uuid4())}


PROFILE = {"age_group": "35-39", "start_date": "2026-01-10", "cycle_day_at_start": 5}


def female_payload(period="baseline", **data):
    d = {"values": {"f_dryness": 7, "f_burning": 0, "f_libido": 3}, "na": [], "menstrual_status": "regular", "cycle_day": 4}
    d.update(data)
    return {"sex": "female", "profile": PROFILE, "period": period, "data": d}


def test_static_and_headers(client):
    r = client.get("/")
    assert r.status_code == 200 and "Дневник исследования" in r.text
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert client.get("/schema.json").json()["version"] == 3


def test_requires_client_id(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"X-Client-Id": "short"}).status_code == 401


def test_create_history_and_isolation(client):
    h = hdr()
    r = client.post("/api/entries", json=female_payload(), headers=h)
    assert r.status_code == 200, r.text
    st = r.json()
    assert st["profiles"][0]["age_group"] == "35-39"
    e = st["entries"][0]
    assert e["data"]["values"] == {"f_dryness": 7, "f_burning": 0, "f_libido": 3}
    # baseline не хранит переносимость/общую оценку
    assert "overall" not in e["data"]
    # другой браузер не видит чужую историю
    assert client.get("/api/me", headers=hdr()).json() == {"profiles": [], "entries": []}
    assert client.delete(f"/api/entries/{e['id']}", headers=hdr()).status_code == 404


def test_missing_values_not_zero_and_na(client):
    h = hdr()
    p = female_payload("d7", values={"f_dryness": 4, "f_libido": 9, "f_arousal": None}, na=["sexual"],
                       reactions=["irritation"], overall="moderate", supp_count=7)
    st = client.post("/api/entries", json=p, headers=h).json()
    d = st["entries"][0]["data"]
    assert d["values"] == {"f_dryness": 4}  # NA-раздел и пустые значения отброшены
    assert d["na"] == ["sexual"] and d["reactions"] == ["irritation"] and d["overall"] == "moderate"


@pytest.mark.parametrize("bad", [
    {"values": {"f_dryness": 11}},
    {"values": {"f_dryness": -1}},
    {"values": {"f_dryness": "5"}},
    {"values": {"m_libido": 5}},
    {"na": ["symptoms"]},
    {"menstrual_status": "x"},
])
def test_validation(client, bad):
    assert client.post("/api/entries", json=female_payload(**bad), headers=hdr()).status_code == 400


def test_validation_profile(client):
    p = female_payload()
    p["profile"] = {**PROFILE, "age_group": "17"}
    assert client.post("/api/entries", json=p, headers=hdr()).status_code == 400
    p["profile"] = {**PROFILE, "start_date": "2026-13-01"}
    assert client.post("/api/entries", json=p, headers=hdr()).status_code == 400


def test_male_entry_with_bp_and_counts(client):
    h = hdr()
    p = {"sex": "male", "profile": {"age_group": "60-64", "start_date": "2026-01-01"}, "period": "w4",
         "data": {"values": {"m_nocturia": 3, "m_bleeding": 0, "m_frequency": 6}, "bp_sys": 135, "bp_dia": 85,
                  "reactions": ["headache"], "overall": "slight", "menstrual_status": "regular"}}
    st = client.post("/api/entries", json=p, headers=h).json()
    d = st["entries"][0]["data"]
    assert d["values"]["m_nocturia"] == 3 and d["bp_sys"] == 135
    assert "menstrual_status" not in d  # женские поля не сохраняются в мужском дневнике
    p["data"]["values"]["m_nocturia"] = 21
    assert client.post("/api/entries", json=p, headers=h).status_code == 400


def test_update_delete_and_delete_all(client):
    h = hdr()
    st = client.post("/api/entries", json=female_payload(), headers=h).json()
    eid = st["entries"][0]["id"]
    upd = female_payload("baseline", values={"f_dryness": 2})
    upd["profile"] = {**PROFILE, "age_group": "40-44"}
    st = client.put(f"/api/entries/{eid}", json=upd, headers=h).json()
    assert st["entries"][0]["data"]["values"] == {"f_dryness": 2}
    assert st["profiles"][0]["age_group"] == "40-44"
    client.post("/api/entries", json=female_payload("d7"), headers=h)
    st = client.delete(f"/api/entries/{eid}", headers=h).json()
    assert len(st["entries"]) == 1
    assert client.delete("/api/me", headers=h).json() == {"profiles": [], "entries": []}


def test_owner_access_is_server_checked(client):
    h = hdr()
    client.post("/api/entries", json=female_payload(), headers=h)
    assert client.get("/api/owner/data").status_code == 403
    assert client.get("/api/owner/data", headers={"X-Owner-Token": "guess"}).status_code == 403
    assert client.post("/api/owner/activate", json={"code": "wrong"}).status_code == 403
    tok = client.post("/api/owner/activate", json={"code": "test-owner-code"}).json()["token"]
    oh = {"X-Owner-Token": tok}
    assert client.get("/api/owner/check", headers=oh).json() == {"owner": True}
    data = client.get("/api/owner/data", headers=oh).json()
    assert len(data["participants"]) == 1 and len(data["entries"]) == 1
    assert "client_hash" not in data["participants"][0]
    client.post("/api/owner/logout", headers=oh)
    assert client.get("/api/owner/data", headers=oh).status_code == 403


def test_owner_bruteforce_limit(client):
    for _ in range(5):
        assert client.post("/api/owner/activate", json={"code": "nope"}).status_code == 403
    assert client.post("/api/owner/activate", json={"code": "test-owner-code"}).status_code == 429


def test_backup(client):
    client.post("/api/entries", json=female_payload(), headers=hdr())
    path = client.srv.backup_once()
    con = sqlite3.connect(path)
    assert con.execute("SELECT COUNT(*) FROM entries").fetchone()[0] == 1
    con.close()


def test_seed_generator():
    from backend.seed_demo import generate
    d = generate(n_female=5, n_male=5, n_solaris=4)
    assert len(d["participants"]) == 14
    assert all(e["period"] for e in d["entries"])
    # вымышленные данные проходят ту же проверку, что и настоящие анкеты
    import backend.app as srv
    by_id = {p["id"]: p for p in d["participants"]}
    for e in d["entries"]:
        p = by_id[e["participant_id"]]
        srv.validate_entry({"sex": p["sex"], "period": e["period"], "profile": {
            "age_group": p["age_group"], "start_date": p["start_date"], "cycle_day_at_start": p["cycle_day_at_start"],
            "fields": p.get("profile") or {}}, "data": e["data"]})


def test_restore_and_merge(client):
    tok = client.post("/api/owner/activate", json={"code": "test-owner-code"}).json()["token"]
    oh = {"X-Owner-Token": tok}
    old, new = hdr(), {"X-Client-Id": "K7QM-2XPD-9HRT-4WCA"}
    pid_old = client.post("/api/entries", json=female_payload(), headers=old).json()["profiles"][0]["id"]
    pid_new = client.post("/api/entries", json=female_payload("d5"), headers=new).json()["profiles"][0]["id"]
    link = client.post("/api/owner/restore-link", json={"participant_id": pid_old}, headers=oh).json()["token"]
    assert client.post("/api/owner/restore-link", json={"participant_id": pid_old}).status_code == 403
    assert client.get(f"/api/restore/{link}").json()["entries"] == 1
    st = client.post(f"/api/restore/{link}", headers=new).json()
    assert [p["id"] for p in st["profiles"]] == [pid_old] and len(st["entries"]) == 2
    assert client.get("/api/me", headers=old).json()["entries"] == []
    assert client.post(f"/api/restore/{link}", headers=new).status_code == 400
    # rekey
    legacy = hdr()
    client.post("/api/entries", json=female_payload(), headers=legacy)
    st = client.post("/api/rekey", json={"new": "ABCD-EFGH-JKLM-NPQR"}, headers=legacy).json()
    assert len(st["entries"]) == 1
    # merge
    a, b = hdr(), hdr()
    pa = client.post("/api/entries", json=female_payload(), headers=a).json()["profiles"][0]["id"]
    pb = client.post("/api/entries", json=female_payload("d2"), headers=b).json()["profiles"][0]["id"]
    assert client.post("/api/owner/merge", json={"a": pa, "b": pb}, headers=oh).json() == {"kept": pa}
    assert len(client.get("/api/me", headers=b).json()["entries"]) == 2
    assert pid_new != pid_old


def test_deleted_by_participant_kept_for_owner(client):
    tok = client.post("/api/owner/activate", json={"code": "test-owner-code"}).json()["token"]
    h = hdr()
    client.post("/api/entries", json=female_payload(), headers=h)
    eid = client.post("/api/entries", json=female_payload("d1"), headers=h).json()["entries"][-1]["id"]
    assert len(client.delete(f"/api/entries/{eid}", headers=h).json()["entries"]) == 1
    assert client.put(f"/api/entries/{eid}", json=female_payload("d1"), headers=h).status_code == 404
    assert client.delete("/api/me", headers=h).json() == {"profiles": [], "entries": []}
    data = client.get("/api/owner/data", headers={"X-Owner-Token": tok}).json()
    assert len(data["entries"]) == 2 and all(e["deleted_at"] for e in data["entries"])
    assert {e["deleted_kind"] for e in data["entries"]} == {"entry", "all"}
    assert data["participants"][0]["deleted_at"]
    assert len(client.post("/api/entries", json=female_payload(), headers=h).json()["profiles"]) == 1


def test_one_time_recovery_codes(client):
    old, new = hdr(), hdr()
    assert client.post("/api/recovery", headers=old).status_code == 400
    client.post("/api/entries", json=female_payload(), headers=old)
    codes = client.post("/api/recovery", headers=old).json()["codes"]
    assert len(codes) == 4
    assert client.get(f"/api/recovery/{codes[0].lower()}").json()["profiles"][0]["entries"] == 1
    assert len(client.post(f"/api/recovery/{codes[0]}", headers=new).json()["entries"]) == 1
    assert client.get("/api/me", headers=old).json()["entries"] == []
    assert client.post(f"/api/recovery/{codes[0]}", headers=hdr()).status_code == 400
    assert len(client.post(f"/api/recovery/{codes[1]}", headers=hdr()).json()["entries"]) == 1


def test_owner_hard_delete(client):
    tok = client.post("/api/owner/activate", json={"code": "test-owner-code"}).json()["token"]
    oh = {"X-Owner-Token": tok}
    h = hdr()
    st = client.post("/api/entries", json=female_payload(), headers=h).json()
    st = client.post("/api/entries", json=female_payload("d1"), headers=h).json()
    e1, e2 = st["entries"][0]["id"], st["entries"][1]["id"]
    assert client.delete(f"/api/owner/entries/{e2}").status_code == 403
    assert client.delete(f"/api/owner/entries/{e2}", headers=oh).json() == {"ok": True}
    assert len(client.get("/api/me", headers=h).json()["entries"]) == 1
    assert client.delete(f"/api/owner/entries/{e1}", headers=oh).status_code == 200
    assert client.get("/api/owner/data", headers=oh).json() == {"participants": [], "entries": []}
    pid = client.post("/api/entries", json=female_payload(), headers=hdr()).json()["profiles"][0]["id"]
    assert client.delete(f"/api/owner/participants/{pid}", headers=oh).json() == {"ok": True}
    assert client.delete(f"/api/owner/participants/{pid}", headers=oh).status_code == 404


# ---------------------------------------------------------------- дневник «Крем SOLARIS»
SOL_PROFILE = {"age_group": "40-44", "start_date": "2026-01-10",
               "fields": {"skin_type": "dry", "conditions": ["acne", "melasma"], "allergy": "no"}}


def solaris_payload(period="baseline", **data):
    d = {"values": {"s_dryness": 6, "s_hydration": 4}, "na": [], "choices": {"outdoor": "lt1"}}
    d.update(data)
    return {"sex": "solaris", "profile": SOL_PROFILE, "period": period, "data": d}


def test_solaris_profile_choices_and_state(client):
    h = hdr()
    r = client.post("/api/entries", json=solaris_payload(), headers=h)
    assert r.status_code == 200, r.text
    st = client.get("/api/me", headers=h).json()
    prof = st["profiles"][0]
    assert prof["sex"] == "solaris" and prof["profile"]["skin_type"] == "dry" and prof["profile"]["conditions"] == ["acne", "melasma"]
    e = st["entries"][0]
    assert e["data"]["choices"] == {"outdoor": "lt1"} and "supp_count" not in e["data"] and "menstrual_status" not in e["data"]
    # следующая анкета: нанесение, зоны, реакции, итоговые вопросы только в w5
    p = solaris_payload("w5", choices={"applied": "yes", "zones": ["neck", "face"], "continue": "yes", "likes": "Хорошая текстура"},
                        reactions=["c_redness"], overall="moderate", values={"s_texture": 8, "s_sunburn": 2}, na=[])
    assert client.post("/api/entries", json=p, headers=h).status_code == 200
    e2 = client.get("/api/me", headers=h).json()["entries"][-1]["data"]
    assert e2["choices"]["zones"] == ["face", "neck"] and e2["choices"]["likes"] == "Хорошая текстура" and e2["reactions"] == ["c_redness"]


def test_solaris_validation(client):
    h = hdr()
    bad = [
        solaris_payload(choices={"applied": "maybe"}),                       # нет такого варианта
        solaris_payload(choices={"zones": "face"}),                          # множественный выбор — список
        solaris_payload(choices={"unknown": "x"}),                           # нет такого вопроса
        solaris_payload("w6"),                                               # срок вне месяца
        solaris_payload(values={"f_dryness": 3}),                            # показатель другого дневника
        solaris_payload("d1", reactions=["headache"]),                       # реакция другого дневника
        {**solaris_payload(), "profile": {**SOL_PROFILE, "fields": {"skin_type": "scaly"}}},
        {**solaris_payload(), "profile": {**SOL_PROFILE, "fields": {"conditions": "acne"}}},
    ]
    for p in bad:
        assert client.post("/api/entries", json=p, headers=h).status_code == 400, p
    # профиль и поля остаются необязательными, а «Не применимо» работает по разделу
    ok = solaris_payload(na=["sun"], values={"s_sunburn": 5})
    ok["profile"] = {"age_group": "40-44", "start_date": "2026-01-10"}
    r = client.post("/api/entries", json=ok, headers=h)
    assert r.status_code == 200
    assert client.get("/api/me", headers=h).json()["entries"][0]["data"]["values"].get("s_sunburn") is None
    # дневник суппозиториев по-прежнему хранит число использованных свечей
    r = client.post("/api/entries", json=female_payload("d3", supp_count=2), headers=h)
    assert r.status_code == 200
