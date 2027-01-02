"""Live regression: several accounts on one server (docs/ACCOUNTS.md).

- Only the owner manages accounts; an invite link works once and sets the password.
- Every API route is called by a second user with the first user's ids: nothing of the first user
  may come back or change. A route added later is covered without touching this file.
- The session-wide filter (services/scope.py) alone hides other people's rows.
- AI connections and their approval page stay inside one account; wrong passwords lock one account only.
- Deleting an account removes its rows and files and leaves the owner's alone.

Requires a running API on a throwaway database (scripts/test-live.sh).
"""
import base64
import hashlib
import json
import os
import re
import sys
import uuid
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from sqlalchemy import delete, func, select, update  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import AgentToken, Attachment, Folder, Note, NoteVersion, Tag, User  # noqa: E402
from app.services import vault  # noqa: E402
from app.services.scope import limit_to_user  # noqa: E402
from owner_key import owner_key  # noqa: E402

BASE = "http://localhost:8000"
MARK = "ownersecret" + uuid.uuid4().hex[:8]
NAME = "지인 " + uuid.uuid4().hex[:5]


def login(client, name, password):
    return client.post("/api/auth/login", data={"username": name, "password": password})


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def ok(response):
    assert response.status_code == 200, (response.request.url, response.status_code, response.text)
    return response.json()


def sweep(client, headers, ids):
    """Call every /api route with the owner's ids as someone else."""
    spec = ok(client.get("/openapi.json"))
    called = 0
    for path, methods in spec["paths"].items():
        if not path.startswith("/api/") or path.startswith("/api/auth/"):
            continue
        for method, details in methods.items():
            url = path
            for key in re.findall(r"{(\w+)}", path):
                url = url.replace("{%s}" % key, ids.get(key, ids["note_id"]))
            query = {}
            for param in details.get("parameters", []):
                if param["in"] != "query":
                    continue
                name = param["name"]
                if name in ids:
                    query[name] = ids[name]
                elif name in ("q", "query"):
                    query[name] = MARK
                elif name in ("start", "end", "day", "date"):
                    query[name] = "2026-12-31"
                elif param.get("required"):
                    query[name] = "x"
            bodies = [None] if method == "get" else [
                {},
                {"name": "taken", "title": "taken", "content": "taken", "folder_id": ids["folder_id"], "base_revision": 1,
                 "note_id": ids["note_id"], "note_ids": [ids["note_id"]], "folder_ids": [ids["folder_id"]], "tag_ids": [ids["tag_id"]],
                 "parent_id": ids["folder_id"], "id": ids["note_id"], "locked": True, "archived": True, "is_favorite": True},
            ]
            for body in bodies:
                response = client.request(method, url, headers=headers, params=query, json=body, follow_redirects=False)
                called += 1
                text = response.text if "zip" not in response.headers.get("content-type", "") else ""
                if response.status_code == 422:  # repeats what was sent
                    continue
                assert MARK not in text.replace(json.dumps(MARK), ""), (method, path, text[:300])
                assert response.status_code < 500, (method, path, response.text)
    return called


def snapshot(client, headers, ids):
    note = ok(client.get(f"/api/notes/{ids['note_id']}", headers=headers))
    folders = [f for f in ok(client.get("/api/folders", headers=headers)) if f["id"] == ids["folder_id"]]
    tags = [t for t in ok(client.get("/api/tags", headers=headers)) if t["id"] == ids["tag_id"]]
    versions = ok(client.get(f"/api/notes/{ids['note_id']}/versions", headers=headers))
    tokens = [{**t, "last_used_at": None} for t in ok(client.get("/api/agent-tokens", headers=headers)) if t["id"] == ids["token_id"]]
    file = client.get(f"/api/attachments/{ids['attachment_id']}/download", headers=headers)
    return note, folders, tags, versions, tokens, file.status_code, file.content


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        owner = bearer(ok(login(client, "local", "1234"))["access_token"])
        assert login(client, "", "1234").status_code in (200, 422)
        me = ok(client.get("/api/auth/me", headers=owner))
        assert me["is_owner"], me

        # ---- invite ----
        made = ok(client.post("/api/accounts", headers=owner, json={"name": f"  {NAME} "}))
        account, invite = made["account"], made["invite"]
        assert account["name"] == NAME and not account["joined"] and account["note_count"] == 0, account
        assert client.post("/api/accounts", headers=owner, json={"name": NAME.upper()}).status_code == 409
        assert client.post("/api/accounts", headers=owner, json={"name": "Local"}).status_code == 422
        assert login(client, NAME, "!").status_code == 401  # no password yet
        assert ok(client.post("/api/auth/invite", json={"invite": invite})) == {"name": NAME, "needs_recovery_code": False}
        assert client.post("/api/auth/invite", json={"invite": "x" * 43}).status_code == 404
        assert client.post("/api/auth/invite/accept", json={"invite": invite, "password": "short"}).status_code == 422
        joined = ok(client.post("/api/auth/invite/accept", json={"invite": invite, "password": "friend-pass-1"}))
        friend, recovery = bearer(joined["access_token"]), joined["recovery_code"]
        assert client.post("/api/auth/invite/accept", json={"invite": invite, "password": "friend-pass-2"}).status_code == 404
        # Having a second user must not break anyone's login. Names ignore case and outer spaces.
        ok(login(client, "local", "1234"))
        ok(login(client, f" {NAME.upper()} ", "friend-pass-1"))
        assert login(client, NAME, "1234").status_code == 401
        assert login(client, "local", "friend-pass-1").status_code == 401
        who = ok(client.get("/api/auth/me", headers=friend))
        assert who["encrypted"] and not who["is_owner"], who
        welcome, = ok(client.get("/api/notes", headers=friend))
        assert welcome["title"] == "처음 오셨나요?" and welcome["id"] == joined["welcome_note_id"]
        # 오늘 노트가 정해져 있어 위젯과 할 일을 바로 쓴다.
        template, = ok(client.get("/api/templates", headers=friend))["templates"]
        assert template["daily"] and [f["id"] for f in ok(client.get("/api/folders", headers=friend))] == [template["target_folder_id"]]

        for method, path in (("GET", ""), ("POST", ""), ("PATCH", f"/{me['id']}"), ("POST", f"/{account['id']}/invite"), ("DELETE", f"/{account['id']}")):
            refused = client.request(method, f"/api/accounts{path}", headers=friend, json={"name": NAME})
            assert refused.status_code == 403, (method, path, refused.status_code)
        assert client.request("DELETE", f"/api/accounts/{me['id']}", headers=owner, json={"name": ""}).status_code == 400

        # ---- one account cannot reach the other ----
        folder = ok(client.post("/api/folders", headers=owner, json={"name": MARK}))
        tag = ok(client.post("/api/tags", headers=owner, json={"name": MARK}))
        note = ok(client.post("/api/notes", headers=owner, json={
            "title": MARK, "content": f"{MARK}\n- [ ] {MARK} @12/31 14:00", "folder_id": folder["id"], "tag_ids": [tag["id"]]}))
        edited = client.patch(f"/api/notes/{note['id']}", headers=owner, json={"content": f"{MARK} two\n- [ ] {MARK} @12/31 14:00", "base_revision": note["revision"]})
        ok(edited)
        file = ok(client.post(f"/api/notes/{note['id']}/attachments", headers=owner, files={"file": (f"{MARK}.txt", MARK.encode())}))
        connection = ok(client.post("/api/agent-tokens", headers=owner, json={"name": MARK, "folder_ids": [folder["id"]]}))
        ids = {"note_id": note["id"], "folder_id": folder["id"], "tag_id": tag["id"], "attachment_id": file["id"],
               "token_id": connection["id"], "account_id": me["id"]}
        with vault.using(owner_key()), SessionLocal() as db:
            version = db.scalars(select(NoteVersion).where(NoteVersion.note_id == uuid.UUID(note["id"]))).first()
            if version:
                ids["version_id"] = str(version.id)
        before = snapshot(client, owner, ids)
        called = sweep(client, friend, ids)
        after = snapshot(client, owner, ids)
        assert before == after, "a request of another user changed the owner's data"
        assert called > 80, called

        # The friend's sizes are their own.
        assert ok(client.get("/api/storage/usage", headers=friend))["total_bytes"] == 0

        # ---- the session filter alone ----
        with vault.using(None), SessionLocal() as db:
            limit_to_user(db, uuid.UUID(account["id"]))
            assert db.get(Note, uuid.UUID(note["id"])) is None
            for model in (Note, Folder, Tag, Attachment, AgentToken):
                owners = set(db.scalars(select(model.user_id)))
                assert owners <= {uuid.UUID(account["id"])}, (model, owners)
            assert db.scalar(select(func.count(Note.id))) == db.scalar(select(func.count(Note.id)).where(Note.user_id == uuid.UUID(account["id"])))
            assert not db.scalars(select(NoteVersion).where(NoteVersion.note_id == uuid.UUID(note["id"]))).all()
            assert db.execute(update(Note).where(Note.id == uuid.UUID(note["id"])).values(title="taken")).rowcount == 0
            assert db.execute(delete(Attachment).where(Attachment.id == uuid.UUID(file["id"]))).rowcount == 0
            db.rollback()

        # ---- AI ----
        own_folder = ok(client.post("/api/folders", headers=friend, json={"name": "friend folder"}))
        ai = ok(client.post("/api/agent-tokens", headers=friend, json={"name": "friend ai", "folder_ids": [own_folder["id"]], "read_all": True}))
        agent = {**bearer(ai["token"]), "Idempotency-Key": uuid.uuid4().hex}
        assert MARK not in client.get("/api/agent/v1/notes", headers=agent, params={"q": MARK}).text
        assert ok(client.get("/api/agent/v1/notes", headers=agent, params={"any_of": [MARK]})) == []
        assert MARK not in client.get("/api/agent/v1/folders", headers=agent).text
        assert client.get(f"/api/agent/v1/notes/{note['id']}", headers=agent).status_code == 404
        redirect = "https://ai.example/cb"
        app = client.post("/oauth/register", json={"redirect_uris": [redirect], "client_name": "app"}).json()
        challenge = base64.urlsafe_b64encode(hashlib.sha256(b"v" * 50).digest()).rstrip(b"=").decode()
        query = {"response_type": "code", "client_id": app["client_id"], "redirect_uri": redirect, "code_challenge": challenge, "code_challenge_method": "S256"}
        choose = client.post("/oauth/authorize", data={**query, "username": NAME, "password": "friend-pass-1"})
        assert "friend ai" in choose.text and MARK not in choose.text, choose.text
        ticket = re.search(r'name="ticket" value="([^"]+)"', choose.text).group(1)
        stolen = client.post("/oauth/authorize", data={**query, "ticket": ticket, "connection": connection["id"]})
        assert stolen.status_code == 400 and "code=" not in stolen.text
        assert "code=" in client.post("/oauth/authorize", data={**query, "ticket": ticket, "connection": ai["id"]}).text

        # ---- upload limit (500 MB for invited people) ----
        own_note = ok(client.post("/api/notes", headers=friend, json={"title": "mine", "content": "", "folder_id": own_folder["id"]}))
        mine = ok(client.post(f"/api/notes/{own_note['id']}/attachments", headers=friend, files={"file": ("a.txt", b"hello")}))
        with SessionLocal() as db:
            db.execute(update(Attachment).where(Attachment.id == uuid.UUID(mine["id"])).values(size_bytes=500 * 1024 * 1024 - 3))
            db.commit()
        full = client.post(f"/api/notes/{own_note['id']}/attachments", headers=friend, files={"file": ("b.txt", b"hello")})
        assert full.status_code == 413 and "500MB" in full.text, full.text

        # ---- passwords ----
        assert client.post("/api/auth/password", headers=friend, json={"current": "nope", "password": "friend-pass-2"}).status_code == 400
        changed = ok(client.post("/api/auth/password", headers=friend, json={"current": "friend-pass-1", "password": "friend-pass-2"}))
        assert client.get("/api/auth/me", headers=friend).status_code == 401  # other devices are signed out
        friend = bearer(changed["access_token"])
        ok(client.get("/api/auth/me", headers=friend))
        for _ in range(5):
            assert login(client, NAME, "wrong").status_code == 401
        assert login(client, NAME, "friend-pass-2").status_code == 429
        ok(login(client, "local", "1234"))  # one person's mistakes do not lock another
        # A forgotten password: a new link, and the old password works until it is used.
        again = ok(client.post(f"/api/accounts/{account['id']}/invite", headers=owner))["invite"]
        ok(client.get("/api/auth/me", headers=friend))
        assert ok(client.post("/api/auth/invite", json={"invite": again}))["needs_recovery_code"]
        for code in ("", "0000-0000-0000-0000-0000-0000"):  # the link alone, which the owner has, opens nothing
            assert client.post("/api/auth/invite/accept", json={"invite": again, "password": "friend-pass-3", "recovery_code": code}).status_code == 400
        regained = ok(client.post("/api/auth/invite/accept", json={"invite": again, "password": "friend-pass-3", "recovery_code": recovery.lower().replace("-", " ")}))
        assert "recovery_code" not in regained
        assert ok(client.get(f"/api/notes/{own_note['id']}", headers=bearer(regained["access_token"])))["title"] == "mine"
        assert client.get("/api/auth/me", headers=friend).status_code == 401

        # ---- delete ----
        uploads = Path(os.environ["UPLOAD_DIR"])
        assert list(uploads.glob(f"*/{own_note['id']}/*"))
        assert client.request("DELETE", f"/api/accounts/{account['id']}", headers=owner, json={"name": "other"}).status_code == 400
        ok(client.request("DELETE", f"/api/accounts/{account['id']}", headers=owner, json={"name": NAME}))
        assert not list(uploads.glob(f"*/{own_note['id']}/*"))
        with SessionLocal() as db:
            assert db.get(User, uuid.UUID(account["id"])) is None
            for model in (Note, Folder, AgentToken):
                assert not db.scalars(select(model.id).where(model.user_id == uuid.UUID(account["id"]))).all()
        assert login(client, NAME, "friend-pass-3").status_code == 401
        assert snapshot(client, owner, ids) == before

        client.delete(f"/api/agent-tokens/{connection['id']}", headers=owner)
        client.delete(f"/api/notes/{note['id']}", headers=owner)
        client.delete(f"/api/folders/{folder['id']}", headers=owner)
        client.delete(f"/api/tags/{tag['id']}", headers=owner)
    print(f"PASS: invites, {called} calls with another user's ids, session filter, AI, upload limit, passwords, account deletion")


if __name__ == "__main__":
    main()
