import base64
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

cryptography = pytest.importorskip("cryptography")
from cryptography.hazmat.primitives import hashes  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402

from backend import webpush  # noqa: E402


def make_browser():
    """Ключи «браузера»-получателя, как в PushSubscription.toJSON()."""
    priv = ec.generate_private_key(ec.SECP256R1())
    auth = b"0123456789abcdef"
    return priv, webpush.b64u(webpush.raw_public(priv.public_key())), webpush.b64u(auth), auth


def decrypt(body: bytes, ua_priv, auth: bytes) -> bytes:
    """Расшифровка на стороне получателя по RFC 8291 — для проверки."""
    salt, rs, idlen = body[:16], int.from_bytes(body[16:20], "big"), body[20]
    as_public = body[21:21 + idlen]
    cipher = body[21 + idlen:]
    assert rs == 4096
    ua_public = webpush.raw_public(ua_priv.public_key())
    as_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_public)
    shared = ua_priv.exchange(ec.ECDH(), as_key)
    ikm = webpush._hkdf(auth, shared, b"WebPush: info\x00" + ua_public + as_public, 32)
    cek = webpush._hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = webpush._hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    plain = AESGCM(cek).decrypt(nonce, cipher, None)
    assert plain.endswith(b"\x02")
    return plain[:-1]


def test_encrypt_roundtrip():
    priv, p256dh, auth_b64, auth = make_browser()
    msg = json.dumps({"title": "Дневник исследования", "body": "Пора"}, ensure_ascii=False).encode()
    assert decrypt(webpush.encrypt(msg, p256dh, auth_b64), priv, auth) == msg


def test_vapid_jwt_valid():
    pub, priv = webpush.generate_vapid()
    header = webpush.vapid_header("https://fcm.googleapis.com/fcm/send/abc", priv, "https://example.org/")
    t = header.split("t=")[1].split(",")[0]
    k = header.split("k=")[1]
    assert k == pub
    h, c, sig = t.split(".")
    claims = json.loads(base64.urlsafe_b64decode(c + "=="))
    assert claims["aud"] == "https://fcm.googleapis.com" and claims["sub"] == "https://example.org/"
    raw = webpush.b64u_dec(sig)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), webpush.b64u_dec(pub))
    key.verify(der, f"{h}.{c}".encode(), ec.ECDSA(hashes.SHA256()))  # не бросает исключение


def test_send_to_local_push_service():
    priv, p256dh, auth_b64, auth = make_browser()
    got = {}

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            got["headers"] = dict(self.headers)
            got["body"] = self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(201)
            self.end_headers()

        def log_message(self, *a):
            pass

    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.handle_request, daemon=True).start()
    endpoint = f"http://127.0.0.1:{srv.server_port}/push/1"
    _, vapid_priv = webpush.generate_vapid()
    # рабочий код отправляет только на https-адреса
    with pytest.raises(ValueError):
        webpush.send(endpoint, p256dh, auth_b64, {"x": 1}, vapid_priv, "https://example.org/")
    # тот же запрос, что формирует send(), на http-адрес тестового сервера
    import urllib.request
    body = webpush.encrypt(json.dumps({"title": "Т"}).encode(), p256dh, auth_b64)
    req = urllib.request.Request(endpoint, data=body, method="POST", headers={
        "Authorization": webpush.vapid_header("https://push.example.org/x", vapid_priv, "https://example.org/"),
        "Content-Encoding": "aes128gcm", "TTL": "60"})
    assert urllib.request.urlopen(req, timeout=5).status == 201
    assert got["headers"]["Content-Encoding"] == "aes128gcm"
    assert json.loads(decrypt(got["body"], priv, auth)) == {"title": "Т"}
