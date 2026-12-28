"""Генератор вымышленных данных для проверки и демонстрационной версии.

    python -m backend.seed_demo --json frontend/demo/demo-data.json   # файл для демо-версии
    python -m backend.seed_demo --db                                  # заполнить локальную базу (только для тестов!)

Все данные полностью вымышлены.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = json.loads((ROOT / "frontend" / "schema.json").read_text("utf-8"))
DAYS = {p["id"]: p["day"] for p in SCHEMA["periods"]}


def clamp(v: float, lo: int, hi: int) -> int:
    return int(max(lo, min(hi, round(v))))


def shown_at(x: dict, period: str) -> bool:
    return (not x.get("only") or period in x["only"]) and (not x.get("exclude") or period not in x["exclude"])


def generate(n_female: int = 34, n_male: int = 28, n_solaris: int = 24, seed: int = 7, today: dt.date | None = None) -> dict:
    rnd = random.Random(seed)
    today = today or dt.date.today()
    ages = [a["id"] for a in SCHEMA["ageGroups"]]
    participants, entries = [], []
    eid = 1
    for pid, sex in enumerate(["female"] * n_female + ["male"] * n_male + ["solaris"] * n_solaris, start=1):
        rnd_sex = SCHEMA["diaries"][sex]
        own = rnd_sex.get("periods")
        weights = [1, 2, 3, 4, 5, 6, 6, 5, 4, 3, 2] if sex != "male" else [1, 1, 2, 3, 4, 5, 6, 6, 5, 4, 3]
        age = rnd.choices(ages, weights)[0]
        reached = rnd.choice(["d7", "d10", "d14", "w3", "w4", "w5", "w5"] if sex == "solaris" else
                             ["d7", "d10", "d14", "d14", "d14", "w3", "w4", "w6", "w8", "w12"])
        na_sec = next((sec["id"] for sec in rnd_sex["sections"] if sec.get("na")), None)
        start = today - dt.timedelta(days=DAYS[reached] + rnd.randint(0, 2))
        responder = rnd.random()  # 0 — без эффекта, 1 — выраженный эффект
        base = {}
        for s in rnd_sex["sections"]:
            for it in s["items"]:
                if it["type"] == "count":
                    base[it["id"]] = rnd.randint(1, 4) if it["id"] == "m_nocturia" else rnd.randint(0, 6)
                elif s["better"] == "lower":
                    base[it["id"]] = rnd.randint(2, 9)
                else:
                    base[it["id"]] = rnd.randint(1, 6)
        sexual_na = rnd.random() < (0.35 if sex == "solaris" else 0.2)
        menopause = sex == "female" and age in ("50-54", "55-59", "60-64", "65-69", "70+")
        status = "menopause" if menopause else rnd.choice(["regular", "regular", "irregular", "unknown"])
        cycle_start = None if menopause or sex == "male" else rnd.randint(1, 28)
        profile = None
        if sex == "solaris":
            profile = {"skin_type": rnd.choice(["dry", "normal", "combo", "sensitive", "oily"]),
                       "sun_reaction": rnd.choice(["burn", "burn_tan", "burn_tan", "tan"]),
                       "conditions": rnd.choice([["none"], ["none"], ["melasma"], ["acne"], ["acne", "melasma"]]),
                       "spf_habit": rnd.choice(["never", "sometimes", "summer", "daily"]),
                       "allergy": "no", "recent": ["none"]}
        participants.append({
            "id": pid, "sex": sex, "age_group": age, "start_date": start.isoformat(),
            "cycle_day_at_start": cycle_start, "profile": profile,
        })
        follow = [p["id"] for p in SCHEMA["periods"] if p["day"] and p["day"] <= DAYS[reached] and (not own or p["id"] in own)]
        # часть ежедневных анкет пропущена — как в жизни
        periods = ["baseline"] + [p for p in follow if p == reached or rnd.random() > 0.15]
        for per in periods:
            day = DAYS[per]
            w = day / 7
            filled = start + dt.timedelta(days=day if day else -rnd.randint(0, 1))
            filled = min(filled, today)
            effect = responder * min(1.0, w / 8)
            values = {}
            for s in rnd_sex["sections"]:
                if s.get("na") and sexual_na:
                    continue
                if not shown_at(s, per):
                    continue
                for it in s["items"]:
                    if rnd.random() < 0.05:
                        continue  # незаполненный пункт
                    b = base[it["id"]]
                    if it["type"] == "count":
                        values[it["id"]] = clamp(b * (1 - 0.6 * effect) + rnd.gauss(0, 0.6), 0, it.get("max", 20))
                    elif s["better"] == "lower":
                        values[it["id"]] = clamp(b - b * 0.7 * effect + rnd.gauss(0, 0.8), 0, 10)
                    else:
                        values[it["id"]] = clamp(b + (9 - b) * 0.6 * effect + rnd.gauss(0, 0.8), 0, 10)
            data: dict = {"values": values, "na": [na_sec] if sexual_na and na_sec else [], "notes": ""}
            if sex == "solaris":
                ch = {"outdoor": rnd.choice(["lt1", "h13", "h13", "gt3", "none"]), "other_protect": rnd.choice(["no", "no", "yes"])}
                if per != "baseline":
                    ch.update({"applied": rnd.choice(["yes", "yes", "yes", "part", "no"]), "times": rnd.choice(["1", "1", "2", "3"]),
                               "zones": rnd.choice([["face"], ["face", "neck"], ["face", "neck", "decollete"]])})
                if per == "w5":
                    ch.update({"continue": rnd.choice(["yes", "yes", "unknown", "no"]), "recommend": rnd.choice(["yes", "yes", "unknown"]),
                               "likes": rnd.choice(["Приятная текстура, быстро впитывается", "Кожа стала ровнее", "Слегка липкий"])})
                data["choices"] = ch
            if sex == "female":
                data["menstrual_status"] = status
                data["cycle_day"] = None if menopause else ((cycle_start or 1) + day - 1) % 28 + 1
            if per != "baseline":
                if rnd_sex["tolerability"].get("count"):
                    data["supp_count"] = rnd.choice([1, 1, 1, 0]) if day <= 14 else rnd.choice([5, 6, 7, 7, 7])
                reactions = [r["id"] for r in rnd_sex["tolerability"]["reactions"] if rnd.random() < 0.02]
                data["reactions"] = reactions
                data["other_reactions"] = "лёгкая слабость" if rnd.random() < 0.03 else ""
                if sex == "male":
                    if rnd.random() < 0.5:
                        data["bp_sys"] = rnd.randint(115, 150)
                        data["bp_dia"] = rnd.randint(70, 95)
                    else:
                        data["bp_sys"] = data["bp_dia"] = None
                score = effect + rnd.gauss(0, 0.15)
                data["overall"] = (
                    "significant" if score > 0.7 else "moderate" if score > 0.45 else
                    "slight" if score > 0.2 else "worse" if score < -0.05 else "none"
                )
            ts = dt.datetime.combine(filled, dt.time(10, 0)).isoformat() + "+00:00"
            entries.append({
                "id": eid, "participant_id": pid, "period": per, "filled_at": filled.isoformat(),
                "data": data, "created_at": ts, "updated_at": ts,
            })
            eid += 1
    return {"participants": participants, "entries": entries}


def write_db(data: dict) -> None:
    from backend import app as srv

    srv.init_db()
    with srv.db() as con:
        for p in data["participants"]:
            chash = hashlib.sha256(f"demo-{p['id']}".encode()).hexdigest()
            cur = con.execute(
                "INSERT INTO participants (client_hash, sex, age_group, start_date, cycle_day_at_start, profile, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (chash, p["sex"], p["age_group"], p["start_date"], p["cycle_day_at_start"],
                 json.dumps(p["profile"], ensure_ascii=False) if p.get("profile") else None, srv.now_iso(), srv.now_iso()),
            )
            new_id = cur.lastrowid
            for e in (x for x in data["entries"] if x["participant_id"] == p["id"]):
                con.execute(
                    "INSERT INTO entries (participant_id, period, filled_at, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (new_id, e["period"], e["filled_at"], json.dumps(e["data"], ensure_ascii=False), e["created_at"], e["updated_at"]),
                )
    print(f"В базу {srv.DB_PATH} добавлено участников: {len(data['participants'])}, анкет: {len(data['entries'])}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--json", help="путь для сохранения JSON")
    ap.add_argument("--db", action="store_true", help="записать в базу данных")
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    demo = generate(seed=args.seed)
    if args.json:
        Path(args.json).write_text(json.dumps(demo, ensure_ascii=False, separators=(",", ":")), "utf-8")
        print(f"Сохранено: {args.json} (участников: {len(demo['participants'])}, анкет: {len(demo['entries'])})")
    if args.db:
        write_db(demo)
    if not args.json and not args.db:
        ap.print_help()
