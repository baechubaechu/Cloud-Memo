"""노트 암호화 (docs/ENCRYPTION.md).

사람마다 무작위 열쇠(노트 열쇠)가 하나 있고, 노트, 첨부, 폴더와 태그 이름은 그 열쇠로 암호화해 저장한다.
열쇠 자체는 어디에도 그대로 저장하지 않는다. 비밀번호로 한 번, 복구 코드로 한 번 감싼 것만 users.vault 에 둔다.
서버는 요청이 올 때만 열쇠를 안다:

- 앱: 로그인할 때 비밀번호로 푼 열쇠를 서버 비밀값으로 감싸 로그인 토큰에 넣는다. 토큰은 기기에만 있다.
- AI 연결: 연결의 비밀값으로만 풀리게 감싼 것(lockbox)을 그 연결의 행에 둔다. 비밀값 원문은 AI 앱에만 있다.

요청 하나의 열쇠는 contextvar 의 상자에 있고, 암호화되는 열(EncryptedText 등)이 읽고 쓸 때 그것을 쓴다.
상자가 정해지지 않은 채로 쓰려 하거나, 암호문을 열쇠 없이 읽으려 하면 오류다. 빈 값으로 넘어가면
노트를 잃을 수 있기 때문이다.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any, BinaryIO, Iterable, Iterator, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import ClauseElement, operators
from sqlalchemy.types import TypeDecorator

from app.config import settings

KEY_BYTES = 32
NONCE_BYTES = 12
# 제어 문자로 시작하므로 사람이 쓴 글과 겹치지 않는다 (겹치면 저장할 때 그 글자를 뺀다).
TEXT_MARK = "\x01v1:"
FILE_MARK = b"CMEMOv1\0"
FILE_OVERHEAD = len(FILE_MARK) + NONCE_BYTES + 16
# 행의 metadata_json 안에서 노트의 내용이나 이름이 들어가는 항목. 나머지(잠금, 아카이브 표시)는 그대로 둔다.
SEALED_META_KEYS = ("obsidian", "pending_link_rename")


class VaultError(RuntimeError):
    """열쇠가 없거나 맞지 않는다."""


class VaultClosed(VaultError):
    """암호화하지 않은 계정으로 시작한 요청이 암호문을 만났다. 그 사이에 다른 기기에서 암호화를 켠 것이다."""


# ---------- 요청의 열쇠 ----------

_UNSET = object()


class _Box:
    """요청 하나가 함께 보는 상자. 열쇠를 정하는 스레드와 쓰는 스레드가 달라서 값이 아니라 상자를 나눠 갖는다."""

    def __init__(self, key: Any = _UNSET) -> None:
        self.key = key


_box: ContextVar[Optional[_Box]] = ContextVar("vault_box", default=None)


class VaultScope:
    """요청마다 빈 상자를 준다 (ASGI 미들웨어)."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        mark = _box.set(_Box())
        try:
            await self.app(scope, receive, send)
        finally:
            _box.reset(mark)


def use(key: Optional[bytes]) -> None:
    """이 요청의 열쇠를 정한다. 암호화하지 않은 계정이면 None."""
    box = _box.get()
    if box is None:
        raise VaultError("no request")
    box.key = key


@contextmanager
def using(key: Optional[bytes]) -> Iterator[None]:
    """요청 밖(서버의 반복 작업, 명령줄, 시험)에서 열쇠를 정해 쓴다."""
    mark = _box.set(_Box(key))
    try:
        yield
    finally:
        _box.reset(mark)


def is_set() -> bool:
    box = _box.get()
    return box is not None and box.key is not _UNSET


def current_key() -> Optional[bytes]:
    box = _box.get()
    if box is None or box.key is _UNSET:
        raise VaultError("the key of this account is not known here")
    return box.key


# ---------- 암호화 ----------


def new_key() -> bytes:
    return secrets.token_bytes(KEY_BYTES)


def _encrypt(key: bytes, data: bytes, aad: bytes = b"") -> bytes:
    nonce = secrets.token_bytes(NONCE_BYTES)
    return nonce + AESGCM(key).encrypt(nonce, data, aad)


def _decrypt(key: bytes, data: bytes, aad: bytes = b"") -> bytes:
    try:
        return AESGCM(key).decrypt(data[:NONCE_BYTES], data[NONCE_BYTES:], aad)
    except (InvalidTag, ValueError) as error:
        raise VaultError("wrong key") from error


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def seal_text(key: Optional[bytes], value: Optional[str]) -> Optional[str]:
    if not value:
        return value
    if key is None:
        while value.startswith(TEXT_MARK):
            value = value[1:]
        return value
    return TEXT_MARK + _b64(_encrypt(key, value.encode("utf-8", "surrogatepass")))


def open_text(key: Optional[bytes], value: Optional[str]) -> Optional[str]:
    if not value or not value.startswith(TEXT_MARK):
        return value
    if key is None:
        raise VaultClosed("encrypted text without a key")
    return _decrypt(key, base64.b64decode(value[len(TEXT_MARK):])).decode("utf-8", "surrogatepass")


def seal_json(key: Optional[bytes], value: Any) -> Any:
    if key is None or not value:
        return value
    return seal_text(key, json.dumps(value, ensure_ascii=False))


def open_json(key: Optional[bytes], value: Any) -> Any:
    if isinstance(value, str) and value.startswith(TEXT_MARK):
        return json.loads(open_text(key, value))
    return value


def seal_meta(key: Optional[bytes], meta: Optional[dict]) -> Optional[dict]:
    if key is None or not meta:
        return meta
    return {k: seal_json(key, v) if k in SEALED_META_KEYS else v for k, v in meta.items()}


def open_meta(key: Optional[bytes], meta: Optional[dict]) -> Optional[dict]:
    if not isinstance(meta, dict):
        return meta
    return {k: open_json(key, v) if k in SEALED_META_KEYS else v for k, v in meta.items()}


# 긴 녹음은 수백 MB 라 통째로 메모리에 올리지 않는다. 적는 모양은 FILE_MARK + nonce + AES-GCM 암호문 + 태그.
PIECE = 1024 * 1024


def _pieces(source: BinaryIO, size: int) -> Iterator[bytes]:
    while size > 0:
        piece = source.read(min(PIECE, size))
        if not piece:
            return
        size -= len(piece)
        yield piece


def seal_stream(key: Optional[bytes], pieces: Iterable[bytes], target: BinaryIO) -> None:
    if key is None:
        for piece in pieces:
            target.write(piece)
        return
    nonce = secrets.token_bytes(NONCE_BYTES)
    target.write(FILE_MARK + nonce)
    sealer = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
    for piece in pieces:
        target.write(sealer.update(piece))
    target.write(sealer.finalize() + sealer.tag)


class SealedFile:
    """적어 둔 파일을 조금씩 읽는다. 열 때 끝까지 한 번 읽어, 열쇠가 맞고 바뀌지 않았는지부터 확인한다."""

    def __init__(self, key: Optional[bytes], path: Path) -> None:
        self._path = path
        self._key: Optional[bytes] = None
        self.size = path.stat().st_size
        if key is None:
            return
        with path.open("rb") as source:
            if source.read(len(FILE_MARK)) != FILE_MARK:
                return
            self._key = key
            self.size -= FILE_OVERHEAD
            self._nonce = source.read(NONCE_BYTES)
            if self.size < 0:
                raise VaultError("wrong key")
            opener = Cipher(algorithms.AES(key), modes.GCM(self._nonce)).decryptor()
            for piece in _pieces(source, self.size):
                opener.update(piece)
            try:
                opener.finalize_with_tag(source.read())
            except (InvalidTag, ValueError) as error:
                raise VaultError("wrong key") from error

    def read(self, start: int = 0, end: Optional[int] = None) -> Iterator[bytes]:
        """start 부터 end 앞까지."""
        end = self.size if end is None else end
        with self._path.open("rb") as source:
            if self._key is None:
                source.seek(start)
                yield from _pieces(source, end - start)
                return
            # GCM 의 본문은 2 부터 세는 CTR 이라 16바이트 단위로 아무 데서나 풀 수 있다.
            block, skip = divmod(start, 16)
            source.seek(len(FILE_MARK) + NONCE_BYTES + block * 16)
            opener = Cipher(algorithms.AES(self._key), modes.CTR(self._nonce + (block + 2).to_bytes(4, "big"))).decryptor()
            for piece in _pieces(source, end - block * 16):
                plain = opener.update(piece)
                yield plain[skip:]
                skip = 0


def blind(key: Optional[bytes], value: str) -> str:
    """같은지만 견줄 값(내용의 해시, 요청의 고유 키). 해시를 그대로 두면 내용을 짐작해 맞춰 볼 수 있다."""
    return value if key is None else hmac.new(key, value.encode(), hashlib.sha256).hexdigest()


# ---------- 암호화되는 열 ----------


def _key_to_read() -> Optional[bytes]:
    return current_key() if is_set() else None


class _NoSql:
    """DB 는 암호문만 보므로 글자를 견주는 조건은 조용히 아무것도 찾지 못한다. 그런 조건은 만들 때 막는다."""

    def operate(self, op, *other, **kwargs):
        # SQLAlchemy 도 열이 목록에 있는지 볼 때 열끼리 == 를 쓴다. 값과 견주는 것만 막는다.
        if op not in (operators.is_, operators.is_not) and not any(isinstance(value, ClauseElement) for value in other):
            raise TypeError("an encrypted column cannot be compared in SQL; load the rows and compare in Python")
        return super().operate(op, *other, **kwargs)


class EncryptedText(TypeDecorator):
    impl = Text
    cache_ok = True

    class comparator_factory(_NoSql, TypeDecorator.Comparator):
        pass

    def process_bind_param(self, value, dialect):
        return seal_text(current_key(), value) if value else value

    def process_result_value(self, value, dialect):
        return open_text(_key_to_read(), value)


class EncryptedJSON(TypeDecorator):
    impl = JSONB
    cache_ok = True

    class comparator_factory(_NoSql, TypeDecorator.Comparator):
        pass

    def process_bind_param(self, value, dialect):
        return seal_json(current_key(), value) if value else value

    def process_result_value(self, value, dialect):
        return open_json(_key_to_read(), value)


class SealedMeta(TypeDecorator):
    """metadata_json: SEALED_META_KEYS 만 암호화한다."""

    impl = JSONB
    cache_ok = True

    def coerce_compared_value(self, op, value):
        # `||` 의 오른쪽은 같은 모양의 dict, `?` (has_key) 의 오른쪽은 이름이다.
        return self if isinstance(value, dict) else Text()

    def process_bind_param(self, value, dialect):
        if not isinstance(value, dict) or not any(k in value for k in SEALED_META_KEYS):
            return value
        return seal_meta(current_key(), value)

    def process_result_value(self, value, dialect):
        return open_meta(_key_to_read(), value)


# ---------- 열쇠를 감싸기 ----------


def _derive(secret: bytes, purpose: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=KEY_BYTES, salt=None, info=b"cloud-memo " + purpose).derive(secret)


def _password_key(password: str, salt: bytes) -> bytes:
    # 로그인 비밀번호(security.py)와 같이 앞 72바이트만 본다. 다르면 로그인은 되는데 노트가 안 열린다.
    return Scrypt(salt=salt, length=KEY_BYTES, n=2**15, r=8, p=1).derive(password.encode("utf-8")[:72])


def wrap_with_password(vault: Optional[dict], key: bytes, password: str) -> dict:
    salt = secrets.token_bytes(16)
    return {**(vault or {"v": 1}), "salt": _b64(salt), "by_password": _b64(_encrypt(_password_key(password, salt), key))}


def open_with_password(vault: dict, password: str) -> bytes:
    return _decrypt(_password_key(password, base64.b64decode(vault["salt"])), base64.b64decode(vault["by_password"]))


# 헷갈리는 글자(I, L, O, U)를 뺀 32자. 24자면 120비트라 대입으로 맞힐 수 없다.
_CODE_LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CODE_LENGTH = 24
_CODE_LOOKALIKES = str.maketrans({"O": "0", "I": "1", "L": "1"})


def new_recovery_code() -> str:
    code = "".join(secrets.choice(_CODE_LETTERS) for _ in range(_CODE_LENGTH))
    return "-".join(code[i:i + 4] for i in range(0, _CODE_LENGTH, 4))


def _recovery_key(code: str) -> bytes:
    letters = "".join(c for c in code.upper().translate(_CODE_LOOKALIKES) if c in _CODE_LETTERS)
    return _derive(letters.encode(), b"recovery")


def wrap_with_recovery(vault: dict, key: bytes, code: str) -> dict:
    return {**vault, "by_recovery": _b64(_encrypt(_recovery_key(code), key))}


def open_with_recovery(vault: dict, code: str) -> bytes:
    return _decrypt(_recovery_key(code), base64.b64decode(vault["by_recovery"]))


def for_token(key: Optional[bytes], subject: str) -> Optional[str]:
    """로그인 토큰에 넣을 열쇠. 토큰과 서버 비밀값이 둘 다 있어야 풀린다."""
    return None if key is None else _b64(_encrypt(_derive(settings.jwt_secret.encode(), b"login"), key, subject.encode()))


def from_token(claim: Optional[str], subject: str) -> Optional[bytes]:
    if not claim:
        return None
    try:
        return _decrypt(_derive(settings.jwt_secret.encode(), b"login"), base64.b64decode(claim), subject.encode())
    except ValueError:
        return None


# ---------- AI 연결의 열쇠 ----------
#
# 비밀값에서 만든 열쇠 쌍의 공개 쪽을 적어 둔다. 그러면 암호화를 켜는 순간에 비밀값 없이도 그 연결만 풀 수 있게
# 감쌀 수 있어서, 이미 붙어 있는 AI 앱을 다시 연결하지 않아도 된다.


def _pair(secret: str) -> X25519PrivateKey:
    return X25519PrivateKey.from_private_bytes(_derive(secret.encode(), b"connection"))


def _public(key: X25519PrivateKey | X25519PublicKey) -> bytes:
    public = key.public_key() if isinstance(key, X25519PrivateKey) else key
    return public.public_bytes(Encoding.Raw, PublicFormat.Raw)


def lockbox(secret: str, key: Optional[bytes]) -> dict:
    """비밀값 하나의 자리. 암호화하지 않은 계정이면 공개 쪽만 있다."""
    return refill({"pub": _b64(_public(_pair(secret)))}, key)


def refill(box: dict, key: Optional[bytes]) -> dict:
    """공개 쪽만 가지고 열쇠를 넣는다 (key 가 None 이면 비운다)."""
    if key is None:
        return {"pub": box["pub"]}
    receiver = base64.b64decode(box["pub"])
    once = X25519PrivateKey.generate()
    shared = once.exchange(X25519PublicKey.from_public_bytes(receiver))
    sender = _public(once)
    return {"pub": box["pub"], "from": _b64(sender), "key": _b64(_encrypt(_derive(shared + sender + receiver, b"lockbox"), key))}


def open_lockbox(box: Optional[dict], secret: str) -> Optional[bytes]:
    """그 비밀값으로 연 열쇠. 열쇠가 든 적이 없으면 None."""
    if not box or "key" not in box:
        return None
    pair = _pair(secret)
    sender = base64.b64decode(box["from"])
    shared = pair.exchange(X25519PublicKey.from_public_bytes(sender))
    return _decrypt(_derive(shared + sender + _public(pair), b"lockbox"), base64.b64decode(box["key"]))
