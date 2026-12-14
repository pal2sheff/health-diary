"""Локальная проверка режима Supabase без облака (только для разработки и тестов).

Эмулирует вызов функций Supabase (POST /rest/v1/rpc/<функция>) поверх локального
PostgreSQL, в котором выполнен supabase/setup.sql, и отдаёт интерфейс из frontend/.
Функции вызываются от имени роли anon — с теми же правами, что у браузера в Supabase.

    pip install "psycopg[binary]"
    HD_PG_DSN="postgresql://postgres@localhost:5432/postgres" python -m backend.dev_supabase --port 8200
"""
from __future__ import annotations

import argparse
import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
FN_RE = re.compile(r"^/rest/v1/rpc/((?:hd|pr)_[a-z_]+)$")
ARG_RE = re.compile(r"^p_[a-z_]+$")


def call(dsn: str, fn: str, args: dict):
    if not all(ARG_RE.match(k) for k in args):
        raise ValueError("bad args")
    # объекты — jsonb, массивы — массивы PostgreSQL (как в PostgREST)
    params = [Jsonb(v) if isinstance(v, dict) else v for v in args.values()]
    named = ", ".join(f"{k} => %s" for k in args)
    with psycopg.connect(dsn, autocommit=False) as con:
        con.execute("set local role anon")
        row = con.execute(f"select to_jsonb({fn}({named}))", params).fetchone()
        con.commit()
        return row[0]


class Handler(SimpleHTTPRequestHandler):
    dsn = ""
    pr_dsn = ""  # база «Первичного приёма» (PR_PG_DSN), по умолчанию та же

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(FRONTEND), **kw)

    def log_message(self, *a):
        pass

    def send_json(self, code: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/priem/js/config.js":
            body = ('window.PRIEM_CONFIG = { mode: "supabase", supabaseUrl: location.origin, '
                    'supabaseKey: "sb_publishable_local_test", nameEntry: false };').encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path.split("?")[0] == "/js/config.js":
            body = (
                'window.APP_CONFIG = { mode: "supabase", supabaseUrl: location.origin, '
                'supabaseKey: "sb_publishable_local_test" };'
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        m = FN_RE.match(self.path)
        if not m or not self.headers.get("apikey"):
            return self.send_json(404, {"message": "not found"})
        try:
            args = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            self.send_json(200, call(self.pr_dsn if m.group(1).startswith("pr_") else self.dsn, m.group(1), args))
        except psycopg.Error as e:
            code = e.sqlstate or ""
            status = 401 if code == "42501" else 404 if code == "42883" else 400
            self.send_json(status, {"code": code, "message": e.diag.message_primary})
        except ValueError:
            self.send_json(400, {"message": "bad request"})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8200)
    args = ap.parse_args()
    Handler.dsn = os.environ["HD_PG_DSN"]
    Handler.pr_dsn = os.environ.get("PR_PG_DSN") or Handler.dsn
    print(f"http://localhost:{args.port}")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
