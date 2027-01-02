"""Reminders for closed web apps (services/push.py): sealed ahead while the notes can be read, sent later without reading them.

Needs the API started with PUSH_CHECK_SECONDS=0 and PUSH_TEST_BASE=http://127.0.0.1:8766 (scripts/test-live.sh does this).
"""
import json
import os
import struct
import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx

os.environ["PUSH_TEST_BASE"] = "http://127.0.0.1:8766"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

import jwt  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402
from sqlalchemy import select, update  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import PushDevice, PushMessage  # noqa: E402
from app.services import push, web_push  # noqa: E402
from app.services.web_push import _mac, _point, b64, unb64  # noqa: E402

API = "http://127.0.0.1:8000/api"
SEOUL = ZoneInfo("Asia/Seoul")


class Phone:
    """What the browser does: makes the keys and opens what the push server hands over."""

    def __init__(self, host="web.push.apple.com"):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)
        self.endpoint = f"https://{host}/{uuid.uuid4().hex}"
        self.path = self.endpoint.split(host)[1]

    def body(self):
        return {"endpoint": self.endpoint, "p256dh": b64(_point(self.key.public_key())), "auth": b64(self.auth)}

    def open(self, data):
        salt, size, length = data[:16], *struct.unpack(">IB", data[16:21])
        assert size == 4096 and length == 65
        sender, sealed = data[21:86], data[86:]
        shared = _mac(self.auth, self.key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), sender)))
        prk = _mac(salt, _mac(shared, b"WebPush: info\0" + _point(self.key.public_key()) + sender + b"\x01"))
        plain = AESGCM(_mac(prk, b"Content-Encoding: aes128gcm\0\x01")[:16]).decrypt(_mac(prk, b"Content-Encoding: nonce\0\x01")[:12], sealed, None)
        return json.loads(plain.rstrip(b"\0")[:-1])


# RFC 8291, appendix A.
assert b64(web_push.seal(
    b"When I grow up, I want to be a watermelon",
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg",
    size=42, _salt=unb64("DGv6ra1nlYgDCS1FRnbzlw"),
    _key=ec.derive_private_key(int.from_bytes(unb64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big"), ec.SECP256R1()),
)) == ("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_"
       "yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")

for good in ("https://web.push.apple.com/abc", "https://fcm.googleapis.com/fcm/send/x:y", "https://wns2-a.notify.windows.com/w/?token=1"):
    assert web_push.valid_endpoint(good), good
for bad in ("http://web.push.apple.com/a", "https://web.push.apple.com.evil.test/a", "https://127.0.0.1/a", "https://web.push.apple.com:8000/a",
            "https://x@web.push.apple.com/a", "https://memo-postgres/", "https://evilpush.apple.com/", "nonsense", "https://[bad"):
    assert not web_push.valid_endpoint(bad), bad

received, answers = [], []


class PushServer(BaseHTTPRequestHandler):
    def do_POST(self):
        received.append((self.path, dict(self.headers), self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(answers.pop(0) if answers else 201)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *_):
        pass


server = HTTPServer(("127.0.0.1", 8766), PushServer)
threading.Thread(target=server.serve_forever, daemon=True).start()


def session(user="local", password="1234"):
    token = httpx.post(f"{API}/auth/login", data={"username": user, "password": password}).raise_for_status().json()["access_token"]
    return httpx.Client(base_url=API, headers={"Authorization": f"Bearer {token}"}, timeout=30)


def sent(phone):
    """What this phone was handed since the last look."""
    mine = [phone.open(data) for path, _, data in received if path == phone.path]
    received.clear()
    return mine


def planned(phone):
    with SessionLocal() as db:
        return [row.send_at.astimezone(SEOUL).strftime("%m-%d %H:%M") for row in db.scalars(
            select(PushMessage).join(PushDevice, PushDevice.id == PushMessage.device_id)
            .where(PushDevice.endpoint == phone.endpoint).order_by(PushMessage.send_at))]


def ring_everything(phone):
    """Pretend every planned time has come."""
    with SessionLocal() as db:
        ids = select(PushDevice.id).where(PushDevice.endpoint == phone.endpoint)
        db.execute(update(PushMessage).where(PushMessage.device_id.in_(ids)).values(send_at=datetime.now(timezone.utc)))
        db.commit()
    return push.send_due()


me = session()
tag = uuid.uuid4().hex[:6]
today = datetime.now(SEOUL)
tomorrow, later = today + timedelta(days=1), today + timedelta(days=2)
day = lambda moment: moment.strftime("%Y-%m-%d")
clock = lambda moment: moment.strftime("%m-%d %H:%M")
at = lambda moment, hour: clock(moment.replace(hour=hour, minute=0))
phone, other = Phone(), Phone("fcm.googleapis.com")
folder = me.post("/folders", json={"name": f"알림 {tag}"}).raise_for_status().json()["id"]
settings = me.post("/templates", json={"name": f"알림 {tag}", "title": "", "content": "", "daily": True, "daily_auto": False, "target_folder_id": folder}).raise_for_status().json()
template = next(row["id"] for row in settings["templates"] if row["name"] == f"알림 {tag}")
diary = None


def plan(*texts):
    """Make these the planned todos (docs/TODOS.md), as the todo screen does."""
    now = [row["text"] for row in me.get("/calendar/todos").raise_for_status().json()["todos"]]
    for text in now:
        if text not in texts:
            me.post("/calendar/todos/remove", json={"text": text}).raise_for_status()
    for text in texts:
        if text not in now:
            me.post("/calendar/todos", json={"text": text}).raise_for_status()


dentist, undated = f"치과 {tag} @{day(tomorrow)} 14:00", f"날짜만 {tag} @{day(tomorrow)}"
try:
    plan(dentist, undated)
    # They are in no note.
    assert all(row["folder_id"] != folder for row in me.get("/notes").raise_for_status().json())
    # A date in a daily note is only text.
    diary = me.post("/notes", json={"title": today.strftime("%Y-%m-%d"), "folder_id": folder, "content": f"- [ ] 글일 뿐 @{day(tomorrow)} 15:00\n"}).raise_for_status().json()

    # Only push servers, only real keys, only when signed in.
    assert me.put("/push/device", json={**phone.body(), "endpoint": "https://127.0.0.1/x"}).status_code == 400
    assert me.put("/push/device", json={**phone.body(), "p256dh": "AAAA"}).status_code == 400
    assert me.put("/push/device", json={**phone.body(), "auth": "한글"}).status_code == 400
    assert httpx.put(f"{API}/push/device", json=phone.body()).status_code == 401
    assert me.post("/push/device/test", json={"endpoint": phone.endpoint}).status_code == 404

    # Turning it on plans what is already written.
    me.put("/push/device", json=phone.body()).raise_for_status()
    assert planned(phone) == [at(tomorrow, 14)], planned(phone)
    # The app tells the server again whenever it opens. That is still one device.
    me.put("/push/device", json=phone.body()).raise_for_status()
    assert planned(phone) == [at(tomorrow, 14)]

    # The words are not in the database.
    with SessionLocal() as db:
        body = db.scalar(select(PushMessage.body).join(PushDevice).where(PushDevice.endpoint == phone.endpoint))
        assert tag.encode() not in body and "치과".encode() not in body and len(body) == 86 + web_push.PADDED + 16

    # The test message.
    me.post("/push/device/test", json={"endpoint": phone.endpoint}).raise_for_status()
    headers = received[0][1]
    key = me.get("/push/key").json()["key"]
    vapid = dict(part.split("=", 1) for part in headers["Authorization"].removeprefix("vapid ").split(", "))
    assert vapid["k"] == key and headers["Content-Encoding"] == "aes128gcm" and int(headers["Ttl" if "Ttl" in headers else "TTL"]) > 0
    claims = jwt.decode(vapid["t"], ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(key)), algorithms=["ES256"], audience="https://web.push.apple.com")
    assert claims["sub"].startswith(("https://", "mailto:"))
    assert sent(phone)[0]["tag"] == "test"

    # Changing a todo plans again at once, for every device.
    me.put("/push/device", json=other.body()).raise_for_status()
    plan(dentist, undated, f"약 {tag} @{day(later)} 08:00")
    assert planned(phone) == planned(other) == [at(tomorrow, 14), at(later, 8)], planned(phone)
    plan(undated)
    assert planned(phone) == []
    plan(dentist, undated)
    assert planned(phone) == [at(tomorrow, 14)]

    # Nothing before its time. Then once, to each device, with the note to open.
    assert push.send_due() == 0 and not received
    assert ring_everything(phone) == 1
    message = sent(phone)
    assert [(row["title"], row["body"], row["note"]) for row in message] == [(f"치과 {tag}", "오후 2:00", diary["id"])], message
    assert push.send_due() == 0 and not received

    # A push server that is down gets it again later, and planning again does not lose it.
    plan(dentist, undated, f"다시 @{day(later)} 10:00")
    answers[:] = [500, 500]
    assert ring_everything(phone) == 0
    received.clear()
    plan(dentist, undated)
    with SessionLocal() as db:
        waiting = db.scalars(select(PushMessage).join(PushDevice).where(PushDevice.endpoint == phone.endpoint, PushMessage.attempts == 1)).all()
        assert len(waiting) == 2 and all(row.send_at > datetime.now(timezone.utc) for row in waiting)
    assert ring_everything(phone) == 3 and len(sent(phone)) == 3

    # Too late to ring: dropped without sending.
    plan(dentist, undated, f"늦음 @{day(later)} 11:00")
    assert push.send_due(datetime.now(timezone.utc) + timedelta(days=4)) == 0 and planned(phone) == [] and not received

    # A locked folder does not show up on the lock screen, even when the app has it open.
    plan(dentist, undated)
    assert planned(phone) == [at(tomorrow, 14)]
    unlock = me.put("/lock/password", json={"password": "lock-1", "login_password": "1234"}).raise_for_status().json()["token"]
    opened = {"X-Folder-Unlock": unlock}
    me.put(f"/folders/{folder}/lock", json={"locked": True}).raise_for_status()
    assert planned(phone) == []
    assert me.get("/calendar/todos").json()["todos"] == [] and me.post("/calendar/todos", json={"text": "x @매일"}).status_code == 423
    me.post("/calendar/todos", json={"text": f"비밀 @{day(later)} 12:00"}, headers=opened).raise_for_status()
    assert planned(phone) == []
    me.put(f"/folders/{folder}/lock", json={"locked": False}, headers=opened).raise_for_status()
    plan(dentist, undated)
    assert planned(phone) == [at(tomorrow, 14)]

    # The browser took the permission away: the push server says so and the device is forgotten.
    answers[:] = [410]
    assert ring_everything(phone) == 0
    assert planned(phone) == [] and me.post("/push/device/test", json={"endpoint": phone.endpoint}).status_code == 404
    received.clear()

    # Removing the todo, and turning it off.
    assert planned(other) == [at(tomorrow, 14)]
    plan(undated)
    assert planned(other) == [], planned(other)
    me.post("/push/device/remove", json={"endpoint": other.endpoint}).raise_for_status()
    with SessionLocal() as db:
        assert db.scalar(select(PushDevice.id).where(PushDevice.endpoint.in_([phone.endpoint, other.endpoint]))) is None
finally:
    for endpoint in (phone.endpoint, other.endpoint):
        me.post("/push/device/remove", json={"endpoint": endpoint})
    me.delete(f"/templates/{template}")
    for row in me.get("/calendar/todos").json()["todos"]:
        me.post("/calendar/todos/remove", json={"text": row["text"]})
    if diary:
        me.delete(f"/notes/{diary['id']}/permanent")
    me.delete(f"/folders/{folder}")
    server.shutdown()

print("push ok")
