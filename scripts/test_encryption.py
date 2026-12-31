"""Live regression: notes encrypted with each person's own key (docs/ENCRYPTION.md).

- Turning it on rewrites everything the owner has, changes nothing the person can see, and leaves no
  readable word in any table or file, even when other requests write at the same moment.
- Devices sign in again; AI connections (token and OAuth) go on without being approved again.
- Password change, recovery code, command line; the daily note on the first access; turning it off again.

Changes the owner's password, so it runs last. Requires a running API on a throwaway database.
"""
import base64
import hashlib
import io
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402
from sqlalchemy import insert, select, text, update  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import AgentToken, Attachment, Folder, Note, User  # noqa: E402
from app.services import vault  # noqa: E402

BASE = "http://localhost:8000"
MARK = "plainword" + uuid.uuid4().hex[:8]
PASSWORD = "owner-pass-1"
UPLOADS = Path(os.environ["UPLOAD_DIR"])


def ok(response):
    assert response.status_code == 200, (str(response.request.url), response.status_code, response.text[:400])
    return response.json()


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def login(client, password):
    return client.post("/api/auth/login", data={"username": "local", "password": password})


def key() -> dict:
    return {"Idempotency-Key": uuid.uuid4().hex}


def readable_places() -> list[str]:
    """Tables and files where the marked word can be read."""
    found = []
    with SessionLocal() as db:
        tables = db.scalars(text("select tablename from pg_tables where schemaname = 'public'")).all()
        assert {"notes", "note_versions", "agent_writes", "agent_log", "users"} <= set(tables)
        for name in tables:
            if db.scalar(text(f'select count(*) from "{name}" t where t::text ilike :word'), {"word": f"%{MARK}%"}):
                found.append(name)
    for path in UPLOADS.rglob("*"):
        if MARK in path.name or (path.is_file() and MARK.encode() in path.read_bytes()):
            found.append("file")
    return sorted(set(found))


def snapshot(client, headers, note_ids, files):
    """Everything the person sees, dates and version numbers included."""
    def get(path, **params):
        return ok(client.get(path, headers=headers, params=params))

    return {
        "lists": [get("/api/notes", archived=flag) for flag in ("false", "true")] + [get("/api/notes", trash=True)],
        "notes": [get(f"/api/notes/{i}") for i in note_ids],
        "versions": [get(f"/api/notes/{i}/versions") for i in note_ids],
        "backlinks": [get(f"/api/notes/{i}/backlinks") for i in note_ids],
        "found": [get("/api/search", q=q) for q in (MARK, MARK.upper(), f"#{MARK}", "no such words")],
        "rest": [get(p) for p in ("/api/folders", "/api/tags", "/api/templates", "/api/graph", "/api/agent-writes")],
        "log": [row["detail"] for row in get("/api/agent-log") if row["status"] == 409],
        "files": [client.get(f"/api/attachments/{f}/{kind}", headers=headers).content for f in files for kind in ("download", "thumbnail")],
    }


def connect(client, password, connection_id):
    """An AI app goes through the approval page. Returns the client id and its tokens."""
    redirect, verifier = "https://ai.example/cb", "v" * 50
    app = client.post("/oauth/register", json={"redirect_uris": [redirect], "client_name": "app"}).json()["client_id"]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    query = {"response_type": "code", "client_id": app, "redirect_uri": redirect, "code_challenge": challenge, "code_challenge_method": "S256"}
    page = client.post("/oauth/authorize", data={**query, "username": "", "password": password}).text
    ticket = re.search(r'name="ticket" value="([^"]+)"', page).group(1)
    code = re.search(r"code=([\w-]+)", client.post("/oauth/authorize", data={**query, "ticket": ticket, "connection": connection_id}).text).group(1)
    return app, ok(client.post("/oauth/token", data={
        "grant_type": "authorization_code", "client_id": app, "code": code, "redirect_uri": redirect, "code_verifier": verifier}))


def refresh(client, app, tokens):
    return client.post("/oauth/token", data={"grant_type": "refresh_token", "client_id": app, "refresh_token": tokens["refresh_token"]})


def sees_notes(client, secret) -> bool:
    response = client.get("/api/agent/v1/notes", headers=bearer(secret), params={"q": MARK})
    return response.status_code == 200 and any(MARK in n["title"] for n in response.json())


def cli(*args):
    root = Path(__file__).resolve().parents[1] / "api"
    return subprocess.run([sys.executable, "-m", "app.scripts.change_password_cli", *args], cwd=root, capture_output=True, text=True)


def guards():
    """Mistakes that would lose or leak notes are errors, not empty results."""
    secret = vault.new_key()
    sealed = vault.seal_text(secret, MARK)
    assert MARK not in sealed and vault.open_text(secret, sealed) == MARK and sealed != vault.seal_text(secret, MARK)
    for wrong in (None, vault.new_key()):
        try:
            vault.open_text(wrong, sealed)
        except vault.VaultError:
            continue
        raise AssertionError("read without the right key")
    for build in (lambda: Note.title == MARK, lambda: Note.content.ilike(MARK), lambda: Folder.name.in_([MARK])):
        try:
            build()
        except TypeError:
            continue
        raise AssertionError("an encrypted column was compared in SQL")
    # Text that looks like ciphertext stays text.
    with vault.using(None):
        assert vault.open_text(None, vault.seal_text(None, sealed)) == sealed[1:]
    code = vault.new_recovery_code()
    wrapped = vault.wrap_with_recovery({}, secret, code)
    assert vault.open_with_recovery(wrapped, code.lower().replace("-", " ").replace("0", "o").replace("1", "l")) == secret


def main() -> None:
    guards()
    with httpx.Client(base_url=BASE, timeout=120) as client:
        me = ok(login(client, "1234"))
        headers = bearer(me["access_token"])
        if ok(client.get("/api/auth/me", headers=headers))["encrypted"]:
            headers = bearer(ok(client.post("/api/auth/encryption/off", headers=headers, json={"current": "1234"}))["access_token"])
        # The password becomes the key, so a short one is refused.
        assert client.post("/api/auth/encryption", headers=headers, json={"current": "1234"}).status_code == 422
        headers = bearer(ok(client.post("/api/auth/password", headers=headers, json={"current": "1234", "password": PASSWORD}))["access_token"])

        # ---- everything a person can have ----
        folder = ok(client.post("/api/folders", headers=headers, json={"name": f"folder {MARK}"}))["id"]
        tag = ok(client.post("/api/tags", headers=headers, json={"name": MARK}))["id"]
        stroke = {"id": MARK, "tool": "pen", "color": "#000", "width": 1, "opacity": 1, "captureWidth": 100, "points": [[1, 2], [3, 4]]}
        first = ok(client.post("/api/notes", headers=headers, json={"title": f"{MARK} one", "content": f"{MARK} 글\n- [ ] {MARK} @매일", "folder_id": folder, "tag_ids": [tag]}))["id"]
        second = ok(client.post("/api/notes", headers=headers, json={"title": f"{MARK} two", "content": f"see [[{MARK} one!]]", "folder_id": folder}))["id"]
        ok(client.patch(f"/api/notes/{first}", headers=headers, json={"content": f"{MARK} 고친 글", "overlay_strokes": [stroke]}))
        # A rename that is still being typed is kept beside the note.
        ok(client.patch(f"/api/notes/{first}", headers=headers, json={"title": f"{MARK} one!", "update_links": False}))
        gone = ok(client.post("/api/notes", headers=headers, json={"title": f"{MARK} gone", "content": MARK}))["id"]
        ok(client.delete(f"/api/notes/{gone}", headers=headers))
        picture = io.BytesIO()
        Image.new("RGB", (900, 600), "teal").save(picture, "PNG")
        files = [
            ok(client.post(f"/api/notes/{first}/attachments", headers=headers, files={"file": (name, data)}))["id"]
            for name, data in ((f"{MARK} 사진.png", picture.getvalue()), (f"{MARK}.txt", f"0123456789 {MARK}".encode()))
        ]
        ok(client.post("/api/templates", headers=headers, json={
            "name": "데일리", "title": "{{date:YYYY-MM-DD ddd}}", "content": f"# {MARK}", "target_folder_id": folder, "daily": True, "daily_time": "00:00"}))

        connections = [ok(client.post("/api/agent-tokens", headers=headers, json={"name": name, "folder_ids": [folder]})) for name in ("direct", "through oauth", "old")]
        direct, through, old = connections
        agent = bearer(direct["token"])
        written = ok(client.post("/api/agent/v1/notes", headers={**agent, **key()}, json={"title": f"{MARK} ai", "content": MARK}))
        clash = client.patch(f"/api/agent/v1/notes/{written['id']}", headers={**agent, **key()}, json={"title": f"{MARK} two", "expected_revision": written["revision"]})
        assert clash.status_code == 409 and MARK in clash.text  # and so is in the log
        app, tokens = connect(client, PASSWORD, through["id"])
        assert sees_notes(client, tokens["access_token"]) and sees_notes(client, old["token"])
        # A connection made before this feature whose secret the server has not seen since.
        with SessionLocal() as db:
            db.execute(update(AgentToken).where(AgentToken.id == uuid.UUID(old["id"])).values(vault=None))
            db.commit()

        with SessionLocal() as db:
            owner_id = db.scalar(select(User.id).where(User.is_owner))
            with vault.using(None):
                db.execute(insert(Note), [
                    {"id": uuid.uuid4(), "user_id": owner_id, "folder_id": uuid.UUID(folder), "title": f"{MARK} {i}", "content": f"{MARK} 줄 하나\n" * 60, "meta": {},
                     "updated_at": datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(minutes=i)}
                    for i in range(700)])
                db.commit()

        before = snapshot(client, headers, [first, second, written["id"]], files)
        assert len(before["found"][0]) == 100 and before["found"][0] == before["found"][1] and before["found"][2] and not before["found"][3]
        assert before["log"] and before["backlinks"][0], before["log"]
        assert set(readable_places()) >= {"notes", "note_versions", "folders", "tags", "attachments", "agent_writes", "agent_log", "users", "file"}

        # ---- on ----
        assert ok(client.get("/api/auth/encryption", headers=headers)) == {"on": False, "must_reconnect": ["old"]}
        assert client.post("/api/auth/encryption", headers=headers, json={"current": "nope"}).status_code == 400
        # Another device keeps saving while everything is being rewritten.
        busy = ok(client.post("/api/notes", headers=headers, json={"title": f"{MARK} busy", "content": ""}))["id"]
        saved, refused, stop = [], [], threading.Event()

        def keep_saving():
            with httpx.Client(base_url=BASE, timeout=60) as other:
                while not stop.is_set():
                    line = f"{MARK} {len(saved)}"
                    done = other.patch(f"/api/notes/{busy}", headers=headers, json={"content": line})
                    if done.status_code == 200:
                        saved.append(line)
                    else:
                        refused.append(done.status_code)
                        return

        def table_files():
            with SessionLocal() as db:
                return [db.scalar(text(f"select pg_relation_filenode('{name}')")) for name in ("notes", "note_versions", "agent_writes", "users")]

        old_files = table_files()
        writer = threading.Thread(target=keep_saving)
        writer.start()
        time.sleep(0.5)
        started = time.monotonic()
        turned_on = ok(client.post("/api/auth/encryption", headers=headers, json={"current": PASSWORD}))
        seconds = time.monotonic() - started
        writer.join(timeout=30)
        stop.set()
        assert refused == [401] and len(saved) > 1, (refused, len(saved))
        assert client.get("/api/auth/me", headers=headers).status_code == 401  # every device signs in again
        headers, recovery = bearer(turned_on["access_token"]), turned_on["recovery_code"]
        assert ok(client.get(f"/api/notes/{busy}", headers=headers))["content"] == saved[-1]
        ok(client.delete(f"/api/notes/{busy}", headers=headers, params={"permanent": True}))

        def same(now):
            for part in before:
                for number, (is_now, was) in enumerate(zip(now[part], before[part], strict=True)):
                    assert is_now == was, (part, number, [pair for pair in zip(is_now, was) if pair[0] != pair[1]][:2])

        started = time.monotonic()
        ok(client.get("/api/search", headers=headers, params={"q": MARK}))
        search_seconds = time.monotonic() - started
        assert search_seconds < 5, search_seconds
        same(snapshot(client, headers, [first, second, written["id"]], files))
        assert readable_places() == [], readable_places()
        # The tables were written anew, so the old rows are not left in the database files.
        for _ in range(40):
            if all(now != was for now, was in zip(table_files(), old_files)):
                break
            time.sleep(0.5)
        else:
            raise AssertionError("the old rows are still in the database files")
        assert client.post("/api/auth/encryption", headers=headers, json={"current": PASSWORD}).status_code == 409
        part = client.get(f"/api/attachments/{files[1]}/download", headers={**headers, "Range": "bytes=2-4"})
        assert (part.status_code, part.content, part.headers["content-range"]) == (206, b"234", f"bytes 2-4/{11 + len(MARK)}")

        # ---- AI connections go on ----
        assert sees_notes(client, direct["token"]) and sees_notes(client, tokens["access_token"])
        assert not sees_notes(client, old["token"])  # was listed above
        renewed = ok(refresh(client, app, tokens))
        assert refresh(client, app, tokens).status_code == 400
        assert sees_notes(client, renewed["access_token"]) and sees_notes(client, ok(refresh(client, app, renewed))["access_token"])
        ok(client.post(f"/api/agent/v1/notes/{written['id']}/append", headers={**agent, **key()}, json={"content": f"{MARK} more"}))
        assert MARK in ok(client.get(f"/api/notes/{written['id']}", headers=headers))["content"].split("\n")[1]
        once = {**agent, **key()}
        made = [ok(client.post("/api/agent/v1/notes", headers=once, json={"title": f"{MARK} once", "content": MARK})) for _ in range(2)]
        assert made[0]["id"] == made[1]["id"] and made[1]["replayed"]
        late = ok(client.post("/api/agent-tokens", headers=headers, json={"name": "late", "folder_ids": [folder]}))
        late_app, late_tokens = connect(client, PASSWORD, late["id"])
        assert sees_notes(client, late["token"]) and sees_notes(client, late_tokens["access_token"])

        # ---- new things are encrypted too ----
        ok(client.patch(f"/api/notes/{second}", headers=headers, json={"title": f"{MARK} 새 이름", "content": f"{MARK} 새 글"}))
        ok(client.post(f"/api/notes/{second}/attachments", headers=headers, files={"file": (f"{MARK}.txt", MARK.encode())}))
        client.patch(f"/api/agent/v1/notes/{written['id']}", headers={**agent, **key()}, json={"title": f"{MARK} once", "expected_revision": 2})
        assert readable_places() == [], readable_places()

        # ---- passwords ----
        assert login(client, "1234").status_code == 401
        ok(client.post("/api/auth/renew", headers=headers))
        changed = ok(client.post("/api/auth/password", headers=headers, json={"current": PASSWORD, "password": "owner-pass-2"}))
        headers = bearer(changed["access_token"])
        assert sees_notes(client, direct["token"]) and len(ok(client.get("/api/search", headers=headers, params={"q": MARK}))) == 100
        headers = bearer(ok(login(client, "owner-pass-2"))["access_token"])
        fresh = ok(client.post("/api/auth/recovery-code", headers=headers, json={"current": "owner-pass-2"}))["recovery_code"]
        for args in ((), ("--recovery-code", recovery)):  # the first code ended with the second
            refused_cli = cli("--password", "owner-pass-3", *args)
            assert refused_cli.returncode == 1 and "recovery" in refused_cli.stderr, refused_cli.stderr
        ok(login(client, "owner-pass-2"))
        done = cli("--password", "owner-pass-3", "--recovery-code", fresh)
        assert done.returncode == 0, done.stderr
        headers = bearer(ok(login(client, "owner-pass-3"))["access_token"])
        assert ok(client.get(f"/api/notes/{first}", headers=headers))["title"] == f"{MARK} one!"

        # ---- the daily note is there on the first access, for the app and for an AI ----
        from app.config import settings
        from app.main import app as local_app
        from app.services import daily_auto
        settings.daily_check_seconds = 30
        real_now = daily_auto.local_now
        local = TestClient(local_app)  # without the server's own loop
        for day, call in ((1, lambda: local.get("/api/notes", headers=headers)), (2, lambda: local.get("/api/agent/v1/notes", headers=agent))):
            daily_auto._resting.clear()
            daily_auto.local_now = lambda day=day: datetime(2031, 5, day, 3, 0, tzinfo=real_now().tzinfo)
            titles = [n["title"] for n in ok(call())]
            assert titles.count(f"2031-05-0{day} {'목금'[day - 1]}") == 1, titles[:5]
            assert ok(call()) and ok(login(client, "owner-pass-3"))
        assert readable_places() == [], readable_places()

        # ---- off: back to plain rows ----
        assert client.post("/api/auth/encryption/off", headers=headers, json={"current": "nope"}).status_code == 400
        view = lambda: snapshot(client, headers, [first, second, written["id"]], files)  # noqa: E731
        encrypted_view = view()
        headers = bearer(ok(client.post("/api/auth/encryption/off", headers=headers, json={"current": "owner-pass-3"}))["access_token"])
        plain_view = view()
        assert plain_view == encrypted_view
        with SessionLocal() as db:
            assert not db.scalar(text("select count(*) from notes where user_id = :u and content like E'\\x01%'"), {"u": owner_id})
            assert MARK in db.scalar(text("select title from notes where id = :i"), {"i": first})
            paths = db.execute(select(Attachment.storage_path, Attachment.thumbnail_path).where(Attachment.id == uuid.UUID(files[0]))).one()
        assert MARK in paths[0] and (UPLOADS / paths[0]).read_bytes() == picture.getvalue() and paths[1].endswith("_thumb.jpg")
        assert sees_notes(client, direct["token"]) and sees_notes(client, late["token"])
        ok(login(client, "owner-pass-3"))
    print(f"PASS: encryption on and off with 700 notes ({seconds:.1f}s), nothing readable left, search {search_seconds:.2f}s, AI, passwords, recovery, daily note")


if __name__ == "__main__":
    main()
