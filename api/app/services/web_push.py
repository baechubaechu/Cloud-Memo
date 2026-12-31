"""웹 푸시 규격: 기기만 풀 수 있게 잠그기(RFC 8291), 보내는 서버임을 밝히기(RFC 8292), 보내기.

서버의 열쇠는 JWT_SECRET 에서 만든다. JWT_SECRET 을 바꾸면 화면이 다음에 열릴 때 다시 등록한다.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import struct
import time
import urllib.error
import urllib.request
from functools import lru_cache
from urllib.parse import urlsplit

import jwt
from cryptography.hazmat.primitives import hashes, hmac
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.config import settings
from app.services.google_calendar import _NoRedirect

# 등록하는 쪽이 주소를 정하므로, 서버가 아무 곳에나 요청을 보내지 않게 알림 서버만 받는다.
PUSH_HOSTS = ("web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com")
PUSH_HOST_ENDINGS = (".push.apple.com", ".notify.windows.com", ".push.services.mozilla.com")
RECORD_SIZE = 4096
# 글 길이로 내용을 짐작하지 못하게 모두 같은 크기로 채운다.
PADDED = 1024
# 기기가 꺼져 있으면 알림 서버가 이만큼 들고 있는다. 앱들이 지난 알림을 울리는 시간과 같다.
TTL_SECONDS = 12 * 60 * 60

_ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_opener = urllib.request.build_opener(_NoRedirect)


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def valid_endpoint(url: str) -> bool:
    try:
        parts = urlsplit(url)
        host, port = parts.hostname or "", parts.port
    except ValueError:
        return False
    return (
        parts.scheme == "https" and port in (None, 443) and "@" not in parts.netloc and url.isascii() and url.isprintable() and " " not in url
        and (host in PUSH_HOSTS or host.endswith(PUSH_HOST_ENDINGS))
    )


def _point(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def _mac(key: bytes, data: bytes) -> bytes:
    h = hmac.HMAC(key, hashes.SHA256())
    h.update(data)
    return h.finalize()


def read_keys(p256dh: str, auth: str) -> tuple[ec.EllipticCurvePublicKey, bytes]:
    """기기의 공개 열쇠와 비밀값. 모양이 틀리면 ValueError."""
    secret = unb64(auth)
    if len(secret) != 16:
        raise ValueError("auth")
    return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(p256dh)), secret


def seal(data: bytes, p256dh: str, auth: str, *, size: int = PADDED, _salt: bytes | None = None, _key: ec.EllipticCurvePrivateKey | None = None) -> bytes:
    """기기만 풀 수 있는 본문 (aes128gcm). 여기서 쓴 임시 열쇠는 버리므로 서버도 다시 풀지 못한다."""
    device, secret = read_keys(p256dh, auth)
    key = _key or ec.generate_private_key(ec.SECP256R1())
    salt = _salt or os.urandom(16)
    ours = _point(key.public_key())
    shared = _mac(secret, key.exchange(ec.ECDH(), device))
    ikm = _mac(shared, b"WebPush: info\0" + _point(device) + ours + b"\x01")
    prk = _mac(salt, ikm)
    content_key = _mac(prk, b"Content-Encoding: aes128gcm\0\x01")[:16]
    nonce = _mac(prk, b"Content-Encoding: nonce\0\x01")[:12]
    padded = (data + b"\x02").ljust(size, b"\0")
    return salt + struct.pack(">IB", RECORD_SIZE, len(ours)) + ours + AESGCM(content_key).encrypt(nonce, padded, None)


@lru_cache
def _server_key() -> ec.EllipticCurvePrivateKey:
    digest = hashlib.sha512(b"cloud-memo web push\0" + settings.jwt_secret.encode()).digest()
    return ec.derive_private_key(int.from_bytes(digest, "big") % (_ORDER - 1) + 1, ec.SECP256R1())


def server_key() -> str:
    """화면이 등록할 때 넘기는 공개 열쇠."""
    return b64(_point(_server_key().public_key()))


def _authorization(endpoint: str) -> str:
    parts = urlsplit(endpoint)
    claims = {
        "aud": f"https://{parts.netloc}", "exp": int(time.time()) + TTL_SECONDS,
        "sub": settings.public_base_url or "https://localhost",
    }
    return f"vapid t={jwt.encode(claims, _server_key(), algorithm='ES256')}, k={server_key()}"


def send(endpoint: str, body: bytes) -> int:
    """HTTP 상태를 돌려준다. 연결하지 못하면 0."""
    parts = urlsplit(endpoint)
    url = settings.push_test_base + parts.path if settings.push_test_base else endpoint
    request = urllib.request.Request(url, data=body, method="POST", headers={
        "Authorization": _authorization(endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
        "TTL": str(TTL_SECONDS), "Urgency": "high",
    })
    try:
        with _opener.open(request, timeout=10) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (OSError, ValueError):
        return 0


def message(title: str, text: str, *, tag: str, note_id: str | None = None) -> bytes:
    """화면의 서비스 워커(web/worker/index.ts)가 읽는 모양."""
    title = title.encode()[:600].decode(errors="ignore")
    return json.dumps({"title": title, "body": text, "tag": tag, "note": note_id}, ensure_ascii=False).encode()
