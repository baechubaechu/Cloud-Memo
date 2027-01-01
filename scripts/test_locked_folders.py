"""Live regression: folders that open with a password (docs/LOCKED_FOLDERS.md).

Without a valid X-Folder-Unlock token no endpoint may return a title, body or attachment from a locked
folder, and nothing may be written into it. Requires a running API on a throwaway database.
"""
import json
import uuid

import httpx

BASE = "http://localhost:8000"
LOCK = "lock-pass"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234"})
        login.raise_for_status()
        token = login.json()["access_token"]
        client.headers["Authorization"] = f"Bearer {token}"
        tag = uuid.uuid4().hex[:8]
        secret = f"ZZSECRET{tag}"

        def ok(response: httpx.Response):
            assert response.status_code == 200, (response.request.url, response.status_code, response.text)
            return response.json()

        def folder(name: str, parent: str | None = None) -> str:
            return ok(client.post("/api/folders", json={"name": f"{name} {tag}", "parent_id": parent}))["id"]

        def note(title: str, content: str = "", folder_id: str | None = None) -> dict:
            return ok(client.post("/api/notes", json={"title": title, "content": content, "folder_id": folder_id}))

        def lock(folder_id: str, locked: bool, **kw) -> httpx.Response:
            return client.put(f"/api/folders/{folder_id}/lock", json={"locked": locked}, **kw)

        private = folder("private")
        inner = folder(f"{secret} inner", private)
        plain = folder("plain")
        target = note(f"target {tag}", "", plain)
        n1 = note(f"{secret} one", f"{secret} body [[target {tag}]]\n- [ ] {secret} todo", private)
        n2 = note(f"{secret} two", f"{secret} body", inner)
        n3 = note(f"{secret} trashed", "", inner)
        ok(client.delete(f"/api/notes/{n3['id']}"))
        visible = note(f"visible {tag}", f"[[{secret} one]]")
        shot = ok(client.post(f"/api/notes/{n1['id']}/attachments", files={"file": (f"{secret}.txt", b"x", "text/plain")}))
        seq = ok(client.get("/api/sync/changes"))["seq"]

        # A lock needs a password first. Setting it returns a token, but locking hides at once without it.
        assert ok(client.get("/api/lock")) == {"has_password": False, "unlocked": True}
        assert lock(private, True).status_code == 409
        first = ok(client.put("/api/lock/password", json={"password": LOCK}))["token"]
        opened = {"X-Folder-Unlock": first}
        out = ok(lock(private, True))
        assert out["locked"] and out["in_locked"], out
        assert out["updated_at"], out

        # ---- nothing leaks ----
        def leaks() -> None:
            for path, params in (
                ("/api/folders", {}), ("/api/notes", {}), ("/api/notes", {"trash": "true"}), ("/api/notes", {"q": secret}),
                ("/api/notes", {"folder_id": private}), ("/api/search", {"q": secret}), ("/api/search", {"q": secret, "trash": "true"}),
                ("/api/export/manifest", {}), ("/api/agent-writes", {}), ("/api/sync/changes", {"since": seq}),
                (f"/api/notes/{target['id']}/backlinks", {}),
            ):
                response = client.get(path, params=params)
                assert response.status_code == 200, (path, response.text)
                body = response.text.replace(f"[[{secret} one]]", "")
                assert secret not in body, (path, params, body[:400])
            graph = client.get("/api/graph").text
            assert not any(n["id"] in graph for n in (n1, n2, n3)), "locked note in the graph"
            for n in (n1, n2, n3):
                for path in ("", "/versions", "/backlinks"):
                    assert client.get(f"/api/notes/{n['id']}{path}").status_code == 423, (n["title"], path)
            assert client.get(f"/api/attachments/{shot['id']}/download").status_code == 404
            assert client.get(f"/api/attachments/{shot['id']}/thumbnail").status_code == 404

        leaks()
        rows = {f["id"]: f for f in ok(client.get("/api/folders"))}
        assert private in rows and inner not in rows and not rows[plain]["in_locked"]

        # Other devices drop the notes; modification dates stay.
        changes = ok(client.get("/api/sync/changes", params={"since": seq}))
        assert {n1["id"], n2["id"]} <= set(changes["deleted"]) and changes["meta_changed"], changes

        # ---- nothing can be written, moved or removed ----
        for response in (
            client.patch(f"/api/notes/{n1['id']}", json={"content": "x"}),
            client.delete(f"/api/notes/{n1['id']}"),
            client.delete(f"/api/notes/{n1['id']}", params={"permanent": "true"}),
            client.post(f"/api/notes/{n3['id']}/restore"),
            client.post(f"/api/notes/{n1['id']}/tags", json={"tag_ids": []}),
            client.post("/api/notes", json={"title": "x", "folder_id": private}),
            client.post("/api/notes", json={"title": "x", "folder_id": inner}),
            client.patch(f"/api/notes/{visible['id']}", json={"folder_id": private}),
            client.post("/api/notes/move", json={"note_ids": [visible["id"]], "folder_id": private}),
            client.post("/api/notes/move", json={"note_ids": [visible["id"], n1["id"]], "folder_id": plain}),
            client.post("/api/folders", json={"name": "x", "parent_id": private}),
            client.patch(f"/api/folders/{plain}", json={"parent_id": private}),
            client.patch(f"/api/folders/{private}", json={"name": "x"}),
            client.delete(f"/api/folders/{private}"),
            lock(private, False),
            client.get("/api/import/obsidian/status", params={"vault": "v"}),
        ):
            assert response.status_code == 423, (response.request.method, response.request.url, response.status_code, response.text)
        assert client.delete(f"/api/attachments/{shot['id']}").status_code == 404
        assert client.patch(f"/api/folders/{inner}", json={"parent_id": None}).status_code == 404

        # Emptying the trash leaves the hidden note there.
        ok(client.delete("/api/notes/trash"))
        # A rename still repairs the link inside the locked note.
        ok(client.patch(f"/api/notes/{target['id']}", json={"title": f"renamed {tag}"}))

        # ---- opening ----
        assert client.post("/api/lock/unlock", json={"password": "nope"}).status_code == 403
        unlock = ok(client.post("/api/lock/unlock", json={"password": LOCK}))["token"]
        opened = {"X-Folder-Unlock": unlock}
        got = ok(client.get(f"/api/notes/{n1['id']}", headers=opened))
        assert got["in_locked"] and f"renamed {tag}" in got["content"], got
        assert got["updated_at"] >= n1["updated_at"]
        two = ok(client.get(f"/api/notes/{n2['id']}", headers=opened))
        assert two["updated_at"] == n2["updated_at"], "locking must not change the modification date"
        hits = {n["id"]: n for n in ok(client.get("/api/search", params={"q": secret}, headers=opened))}
        assert [m["line_index"] for m in hits[n1["id"]]["matches"]] == [0, 1] and hits[n1["id"]]["match_count"] == 2, hits
        ids = {n["id"] for n in ok(client.get("/api/notes", headers=opened))}
        assert {n1["id"], n2["id"], visible["id"]} <= ids
        assert n3["id"] in {n["id"] for n in ok(client.get("/api/notes", params={"trash": "true"}, headers=opened))}
        assert client.get(f"/api/attachments/{shot['id']}/download", headers=opened).status_code == 200
        ok(client.patch(f"/api/notes/{n1['id']}", json={"content": f"{secret} edited"}, headers=opened))
        leaks()

        # The unlock token is not a login token, and the login token does not unlock.
        assert httpx.get(f"{BASE}/api/notes", headers={"Authorization": f"Bearer {unlock}"}).status_code == 401
        assert client.get(f"/api/notes/{n1['id']}", headers={"X-Folder-Unlock": token}).status_code == 423

        # Deleting a locked folder would let its notes out.
        assert client.delete(f"/api/folders/{private}", headers=opened).status_code == 409
        assert client.delete(f"/api/folders/{inner}", headers=opened).status_code == 409

        # Moving a folder in hides it on other devices, moving it out shows it again.
        wrap = folder("wrap")
        inside = note(f"{secret} wrapped", "", wrap)
        seq2 = ok(client.get("/api/sync/changes"))["seq"]
        ok(client.patch(f"/api/folders/{wrap}", json={"parent_id": private}, headers=opened))
        assert inside["id"] in ok(client.get("/api/sync/changes", params={"since": seq2}))["deleted"]
        leaks()
        seq2 = ok(client.get("/api/sync/changes"))["seq"]
        ok(client.patch(f"/api/folders/{wrap}", json={"parent_id": None}, headers=opened))
        assert inside["id"] in {n["id"] for n in ok(client.get("/api/sync/changes", params={"since": seq2}))["notes"]}
        ok(client.delete(f"/api/notes/{inside['id']}", params={"permanent": "true"}))

        # What an AI wrote into a folder that was locked later stays out of the write log.
        shared = folder("shared")
        agent = ok(client.post("/api/agent-tokens", json={"name": tag, "folder_ids": [shared]}))
        ai = {"Authorization": f"Bearer {agent['token']}", "Idempotency-Key": tag}
        written = client.post("/api/agent/v1/notes", json={"title": f"{secret} ai", "content": secret}, headers=ai)
        assert written.status_code == 200, written.text
        assert secret in client.get("/api/agent-writes").text
        ok(lock(shared, True))
        leaks()
        entry = next(w for w in ok(client.get("/api/agent-writes", headers=opened)) if w["note_id"] == written.json()["id"])
        assert client.post(f"/api/agent-writes/{entry['id']}/undo").status_code == 404
        # A device that repeats a create by id (web/src/lib/offlineApi.ts) must not get a locked row or a server error.
        assert client.post("/api/notes", json={"id": n1["id"], "title": "x"}).status_code == 423
        assert client.post("/api/folders", json={"id": inner, "name": "x"}).status_code == 423

        # The AI does not get in even while the app is open.
        assert secret not in client.get("/api/agent/v1/notes", headers={**ai, **opened}).text

        # ---- password: change with the old one, or with the login password when forgotten ----
        assert client.put("/api/lock/password", json={"password": "other"}).status_code == 403
        assert client.put("/api/lock/password", json={"password": "other", "current": "bad"}).status_code == 403
        assert client.put("/api/lock/password", json={"password": "other", "login_password": "bad"}).status_code == 403
        ok(client.put("/api/lock/password", json={"password": "other", "current": LOCK}))
        assert client.get(f"/api/notes/{n1['id']}", headers=opened).status_code == 423, "old unlock tokens must stop working"
        reset = ok(client.put("/api/lock/password", json={"password": "third", "login_password": "1234"}))["token"]
        opened = {"X-Folder-Unlock": reset}
        assert ok(client.get(f"/api/notes/{n1['id']}", headers=opened))["content"] == f"{secret} edited"

        # Removing the lock brings everything back.
        seq3 = ok(client.get("/api/sync/changes"))["seq"]
        ok(lock(private, False, headers=opened))
        ok(lock(shared, False, headers=opened))
        assert n1["id"] in {n["id"] for n in ok(client.get("/api/sync/changes", params={"since": seq3}))["notes"]}
        assert not ok(client.get(f"/api/notes/{n1['id']}"))["in_locked"]

        # Wrong guesses are slowed down.
        codes = [client.post("/api/lock/unlock", json={"password": "x"}).status_code for _ in range(7)]
        assert codes[0] == 403 and codes[-1] == 429, codes
        assert client.get("/api/notes").status_code == 200
        for n in (n1, n2, n3, target, visible, written.json()):
            client.delete(f"/api/notes/{n['id']}", params={"permanent": "true"})
        for f in (inner, private, plain, wrap, shared):
            client.delete(f"/api/folders/{f}")
        print("PASS: locked folders", json.dumps({"checked": True}))


if __name__ == "__main__":
    main()
