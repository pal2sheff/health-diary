"""Минимальная отправка Web Push (RFC 8030/8291/8292) на основе библиотеки cryptography.

Используется для ежедневных напоминаний участникам. Содержимое уведомления шифруется
ключами браузера получателя (aes128gcm), запрос подписывается ключом VAPID.
"""
from __future__ import annotations

import base64
import json
import os
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

RECORD_SIZE = 4096


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def b64u_dec(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def raw_public(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def generate_vapid() -> tuple[str, str]:
    """Возвращает (публичный ключ для браузера, закрытый ключ) в base64url."""
    priv = ec.generate_private_key(ec.SECP256R1())
    d = priv.private_numbers().private_value.to_bytes(32, "big")
    return b64u(raw_public(priv.public_key())), b64u(d)


def load_private(d_b64: str) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(b64u_dec(d_b64), "big"), ec.SECP256R1())


def _hkdf(salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def encrypt(payload: bytes, p256dh: str, auth: str, *, salt: bytes | None = None,
            sender: ec.EllipticCurvePrivateKey | None = None) -> bytes:
    """Шифрование содержимого по RFC 8291 (Content-Encoding: aes128gcm)."""
    ua_public = b64u_dec(p256dh)
    auth_secret = b64u_dec(auth)
    sender = sender or ec.generate_private_key(ec.SECP256R1())
    as_public = raw_public(sender.public_key())
    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    shared = sender.exchange(ec.ECDH(), ua_key)
    ikm = _hkdf(auth_secret, shared, b"WebPush: info\x00" + ua_public + as_public, 32)
    salt = salt or os.urandom(16)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    if len(payload) > RECORD_SIZE - 17 - 86:
        raise ValueError("Слишком длинное уведомление")
    cipher = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    header = salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(as_public)]) + as_public
    return header + cipher


def vapid_header(endpoint: str, private_b64: str, subject: str, ttl_hours: int = 12) -> str:
    priv = load_private(private_b64)
    parts = urlsplit(endpoint)
    claims = {"aud": f"{parts.scheme}://{parts.netloc}", "exp": int(time.time()) + ttl_hours * 3600, "sub": subject}
    signing_input = (b64u(json.dumps({"typ": "JWT", "alg": "ES256"}).encode()) + "." +
                     b64u(json.dumps(claims, separators=(",", ":")).encode())).encode()
    r, s = decode_dss_signature(priv.sign(signing_input, ec.ECDSA(hashes.SHA256())))
    jwt = signing_input.decode() + "." + b64u(r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    return f"vapid t={jwt}, k={b64u(raw_public(priv.public_key()))}"


def send(endpoint: str, p256dh: str, auth: str, message: dict, private_b64: str, subject: str,
         ttl_seconds: int = 12 * 3600, timeout: float = 15) -> int:
    """Отправляет уведомление. Возвращает HTTP-код ответа push-сервиса (201 — принято)."""
    if not endpoint.startswith("https://"):
        raise ValueError("Некорректный адрес подписки")
    body = encrypt(json.dumps(message, ensure_ascii=False).encode(), p256dh, auth)
    req = urllib.request.Request(endpoint, data=body, method="POST", headers={
        "Authorization": vapid_header(endpoint, private_b64, subject),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(ttl_seconds),
        "Urgency": "normal",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status
    except urllib.error.HTTPError as e:
        return e.code
