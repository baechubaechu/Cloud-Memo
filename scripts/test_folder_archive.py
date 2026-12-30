"""Live regression: a whole folder goes into the archive and comes back, and the archive has its own search.

Requires a running API on a throwaway database.
"""
import uuid

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234"})
        login.raise_for_status()
        client.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        tag = f"arch{uuid.uuid4().hex[:8]}"

        def ok(response: httpx.Response):
            assert response.status_code == 200, (response.request.url, response.status_code, response.text)
            return response.json()

        def folder(name: str, parent: str | None = None) -> str:
            return ok(client.post("/api/folders", json={"name": f"{name} {tag}", "parent_id": parent}))["id"]

        def note(title: str, folder_id: str | None) -> str:
            return ok(client.post("/api/notes", json={"title": f"{title} {tag}", "content": f"본문 {tag}", "folder_id": folder_id}))["id"]

        def archive(folder_id: str, archived: bool, **kw) -> httpx.Response:
            return client.put(f"/api/folders/{folder_id}/archive", json={"archived": archived}, **kw)

        def found(archived: bool) -> set[str]:
            return {n["id"] for n in ok(client.get("/api/search", params={"q": tag, "archived": archived}))}

        def marked() -> set[str]:
            return {f["id"] for f in ok(client.get("/api/folders")) if f["archived"]}

        parent = folder("parent")
        top, other = folder("top", parent), folder("other", parent)
        sub = folder("sub", top)
        deep = folder("deep", sub)
        inside = {note(f"n{i}", place) for i, place in enumerate([top, sub, deep, deep])}
        outside = {note("sibling", other), note("root", None), note("parent", parent)}
        trashed = note("trashed", sub)
        ok(client.delete(f"/api/notes/{trashed}"))
        one = next(iter(inside))
        before = ok(client.get(f"/api/notes/{one}"))
        seq = ok(client.get("/api/sync/changes"))["seq"]

        assert ok(archive(top, True)) == {"folder_count": 3, "note_count": 4}
        assert found(True) == inside and found(False) == outside
        assert {top, sub, deep} <= marked() and not {parent, other} & marked()
        after = ok(client.get(f"/api/notes/{one}"))
        assert after["is_archived"] and after["folder_id"] == before["folder_id"]
        assert (after["updated_at"], after["revision"], after["content"]) == (before["updated_at"], before["revision"], before["content"])
        assert after["archived_at"] and not before["archived_at"]
        changes = ok(client.get("/api/sync/changes", params={"since": seq}))
        assert changes["meta_changed"] and {n["id"] for n in changes["notes"]} == inside, changes
        # Doing it again changes nothing, the date included.
        assert ok(archive(top, True))["note_count"] == 0
        assert ok(client.get(f"/api/notes/{one}"))["archived_at"] == after["archived_at"]
        # One note at a time keeps the date too, and an ordinary save does not move it.
        single = f"/api/notes/{next(iter(outside))}"
        put_in = ok(client.patch(single, json={"is_archived": True}))["archived_at"]
        assert put_in and ok(client.patch(single, json={"is_archived": True, "content": f"고침 {tag}"}))["archived_at"] == put_in
        assert ok(client.patch(single, json={"is_archived": False}))["archived_at"] is None

        # A subfolder can come out alone, and a restored note is where its folder is.
        ok(client.post(f"/api/notes/{trashed}/restore"))
        assert ok(client.get(f"/api/notes/{trashed}"))["is_archived"]
        assert ok(archive(deep, False)) == {"folder_count": 1, "note_count": 2}
        assert deep not in marked() and {top, sub} <= marked()
        assert ok(archive(top, False)) == {"folder_count": 3, "note_count": 3}
        assert not {top, sub, deep} & marked() and found(True) == set() and found(False) == inside | outside | {trashed}

        assert archive(str(uuid.uuid4()), True).status_code == 404
        assert archive("nope", True).status_code == 422

        # A closed locked folder anywhere inside stops the whole move.
        status = ok(client.get("/api/lock"))
        body = {"password": "lock-pass", **({"login_password": "1234"} if status["has_password"] else {})}
        opened = {"X-Folder-Unlock": ok(client.put("/api/lock/password", json=body))["token"]}
        ok(client.put(f"/api/folders/{sub}/lock", json={"locked": True}))
        assert archive(top, True).status_code == 423
        assert not ok(client.get("/api/notes", params={"archived": True, "folder_id": top}))
        assert ok(archive(top, True, headers=opened))["note_count"] == 5
        ok(client.put(f"/api/folders/{sub}/lock", json={"locked": False}, headers=opened))
        ok(archive(top, False))
        print("PASS: folder tree in and out of the archive, archive-only search, dates kept, sync, trash, locked subfolders")


if __name__ == "__main__":
    main()
