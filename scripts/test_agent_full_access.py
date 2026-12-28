"""Live regression: inside its folders an AI connection can do what the user can; outside, nothing.

Covers reading a whole note, editing with a revision check, setting and clearing tags, renaming (links follow), moving
between allowed folders, trashing, and creating, renaming, moving and deleting folders, through
both the HTTPS API and the MCP tools. Also what stays closed: other folders, the folder the
connection was given (cannot be moved or deleted), permanent deletion, a retried request.

Requires a running API on a throwaway database (scripts/test-live.sh).
"""
import uuid

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as user, httpx.Client(base_url=BASE, timeout=30) as ai:
        login = user.post("/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"})
        login.raise_for_status()
        user.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        prefix = f"ZZFULL {uuid.uuid4().hex[:8]}"
        notes: list[str] = []
        folders: list[str] = []
        connections: list[str] = []

        def folder(name: str, parent: str | None = None) -> str:
            r = user.post("/api/folders", json={"name": f"{prefix} {name}", "parent_id": parent})
            r.raise_for_status()
            folders.append(r.json()["id"])
            return r.json()["id"]

        def user_note(title: str, content: str, folder_id: str | None) -> dict:
            r = user.post("/api/notes", json={"title": f"{prefix} {title}", "content": content, "folder_id": folder_id})
            r.raise_for_status()
            notes.append(r.json()["id"])
            return r.json()

        def call(method: str, path: str, body: dict | None = None, key: str | None = "auto") -> httpx.Response:
            headers = dict(ai.headers)
            if key == "auto":
                key = str(uuid.uuid4())
            if key is not None:
                headers["Idempotency-Key"] = key
            return ai.request(method, path, json=body, headers=headers)

        try:
            root = folder("agents")
            sub = folder("news", root)
            other = folder("private")
            r = user.post("/api/agent-tokens", json={"name": f"{prefix} full", "folder_ids": [root]})
            assert r.status_code == 200, r.text
            connections.append(r.json()["id"])
            ai.headers["Authorization"] = f"Bearer {r.json()['token']}"

            mine = user_note("draft", "first line\nsecond line\n", sub)
            secret = user_note("secret", "do not touch", other)
            linker = user_note("linker", f"see [[{mine['title']}]]\n", root)

            # ---- read: the whole note inside, nothing outside ----
            got = call("GET", f"/api/agent/v1/notes/{mine['id']}", key=None)
            assert got.status_code == 200 and got.json()["content"] == "first line\nsecond line\n", got.text
            assert got.json()["revision"] == mine["revision"]
            assert call("GET", f"/api/agent/v1/notes/{secret['id']}", key=None).status_code == 404
            by_body = call("GET", "/api/agent/v1/notes?q=second%20line", key=None).json()
            assert [n["id"] for n in by_body] == [mine["id"]], by_body
            assert call("GET", "/api/agent/v1/notes?q=do%20not%20touch", key=None).json() == []

            # ---- edit: needs the revision that was read; a stale one changes nothing ----
            edit = {"content": "first line\nsecond line, fixed by AI\n", "expected_revision": mine["revision"]}
            assert call("PATCH", f"/api/agent/v1/notes/{mine['id']}", edit, key=None).status_code == 422
            assert call("PATCH", f"/api/agent/v1/notes/{mine['id']}", {"content": "x"}).status_code == 422
            key = str(uuid.uuid4())
            done = call("PATCH", f"/api/agent/v1/notes/{mine['id']}", edit, key)
            assert done.status_code == 200 and done.json()["revision"] == mine["revision"] + 1, done.text
            again = call("PATCH", f"/api/agent/v1/notes/{mine['id']}", edit, key)
            assert again.status_code == 200 and again.json()["replayed"] is True, again.text
            now = user.get(f"/api/notes/{mine['id']}").json()
            assert now["content"] == edit["content"] and now["revision"] == mine["revision"] + 1
            stale = call("PATCH", f"/api/agent/v1/notes/{mine['id']}", {"content": "lost", "expected_revision": mine["revision"]})
            assert stale.status_code == 409 and str(now["revision"]) in stale.text, stale.text
            assert user.get(f"/api/notes/{mine['id']}").json()["content"] == edit["content"]
            # The text from before the AI's edit is in the version history.
            versions = user.get(f"/api/notes/{mine['id']}/versions").json()
            assert any(v["reason"] == "before_ai_edit" for v in versions), versions
            # Outside the folders: not found, and untouched.
            r = call("PATCH", f"/api/agent/v1/notes/{secret['id']}", {"content": "x", "expected_revision": secret["revision"]})
            assert r.status_code == 404, r.text
            assert user.get(f"/api/notes/{secret['id']}").json()["content"] == "do not touch"

            # ---- tags: replace, keep when not sent, clear with an empty list ----
            path = f"/api/agent/v1/notes/{mine['id']}"

            def tags_of(note_id: str) -> list[str]:
                return sorted(t["name"] for t in user.get(f"/api/notes/{note_id}").json()["tags"])

            old = user.post("/api/tags", json={"name": f"{prefix} Old"})
            old.raise_for_status()
            user.post(f"/api/notes/{mine['id']}/tags", json={"tag_ids": [old.json()["id"]]}).raise_for_status()
            assert call("GET", path, key=None).json()["tags"] == [f"{prefix} Old"]
            found = call("GET", "/api/agent/v1/notes?q=fixed%20by%20AI", key=None).json()
            assert found[0]["tags"] == [f"{prefix} Old"], found
            rev = found[0]["revision"]
            assert call("PATCH", path, {"tags": ["x"]}).status_code == 422
            assert call("PATCH", path, {"tags": ["x"], "expected_revision": rev - 1}).status_code == 409
            assert call("PATCH", path, {"tags": [" ", "#"], "expected_revision": rev}).status_code == 422
            assert call("PATCH", path, {"tags": [f"t{i}" for i in range(21)], "expected_revision": rev}).status_code == 422
            assert call("PATCH", f"/api/agent/v1/notes/{secret['id']}", {"tags": ["x"], "expected_revision": secret["revision"]}).status_code == 404
            assert tags_of(mine["id"]) == [f"{prefix} Old"] and tags_of(secret["id"]) == []
            # An existing tag is found whatever its case; a new one is created.
            key = str(uuid.uuid4())
            change = {"tags": [f"{prefix} old", f"#{prefix} new"], "expected_revision": rev}
            r = call("PATCH", path, change, key)
            assert r.status_code == 200 and r.json()["tags"] == [f"{prefix} Old", f"{prefix} new"], r.text
            # The revision counts title and body changes only, as when the user changes tags in the app.
            assert r.json()["revision"] == rev and tags_of(mine["id"]) == [f"{prefix} Old", f"{prefix} new"]
            assert call("PATCH", path, change, key).json()["replayed"] is True
            assert user.get(f"/api/notes/{mine['id']}").json()["content"] == edit["content"]
            # Not sent: kept. The same tags again: nothing changes.
            r = call("PATCH", path, {"content": edit["content"] + "more\n", "expected_revision": rev})
            assert r.json()["tags"] == [f"{prefix} Old", f"{prefix} new"], r.text
            r = call("PATCH", path, {"content": edit["content"], "tags": change["tags"], "expected_revision": rev + 1})
            assert r.json()["revision"] == rev + 2 and tags_of(mine["id"]) == [f"{prefix} Old", f"{prefix} new"]
            r = call("PATCH", path, {"tags": change["tags"], "expected_revision": rev + 2})
            assert r.status_code == 200 and r.json()["revision"] == rev + 2, r.text
            r = call("PATCH", path, {"tags": [], "expected_revision": rev + 2})
            assert r.json()["tags"] == [] and tags_of(mine["id"]) == [], r.text
            record = next(w for w in user.get("/api/agent-writes").json() if w["note_id"] == mine["id"])
            assert record["kind"] == "tags" and f"#{prefix} Old #{prefix} new → 없음" in record["excerpt"], record
            now = user.get(f"/api/notes/{mine['id']}").json()

            # ---- rename: links in other notes follow ----
            renamed = call("PATCH", f"/api/agent/v1/notes/{mine['id']}", {"title": f"{prefix} final", "expected_revision": now["revision"]})
            assert renamed.status_code == 200 and renamed.json()["title"] == f"{prefix} final", renamed.text
            assert f"{prefix} final" in user.get(f"/api/notes/{linker['id']}").json()["content"]

            # ---- move: only between allowed folders ----
            rev = user.get(f"/api/notes/{mine['id']}").json()["revision"]
            out = call("PATCH", f"/api/agent/v1/notes/{mine['id']}", {"folder_id": other, "expected_revision": rev})
            assert out.status_code == 404, out.text
            moved = call("PATCH", f"/api/agent/v1/notes/{mine['id']}", {"folder_id": root, "expected_revision": rev})
            assert moved.status_code == 200 and moved.json()["folder_id"] == root, moved.text
            assert user.get(f"/api/notes/{mine['id']}").json()["folder_id"] == root

            # ---- folders: create (same name returns the existing one), rename, move, delete when empty ----
            made = call("POST", "/api/agent/v1/folders", {"name": "2027"})
            assert made.status_code == 200 and made.json()["created"] is True and made.json()["parent_id"] == root, made.text
            year = made.json()["id"]
            folders.append(year)
            same = call("POST", "/api/agent/v1/folders", {"name": "2027", "parent_id": root})
            assert same.json()["id"] == year and same.json()["created"] is False, same.text
            assert call("POST", "/api/agent/v1/folders", {"name": "x", "parent_id": other}).status_code == 404
            assert call("POST", "/api/agent/v1/folders", {"name": "  "}).status_code == 422
            r = call("PATCH", f"/api/agent/v1/folders/{year}", {"name": "2027 archive", "parent_id": sub})
            assert r.status_code == 200 and r.json()["parent_id"] == sub and r.json()["path"].endswith("/2027 archive"), r.text
            assert call("PATCH", f"/api/agent/v1/folders/{sub}", {"parent_id": year}).status_code == 400
            assert call("PATCH", f"/api/agent/v1/folders/{other}", {"name": "mine now"}).status_code == 404
            # The folder the connection was given: rename yes, move and delete no.
            top = call("PATCH", f"/api/agent/v1/folders/{root}", {"name": f"{prefix} Agents"})
            assert top.status_code == 200 and top.json()["name"] == f"{prefix} Agents", top.text
            assert call("PATCH", f"/api/agent/v1/folders/{root}", {"parent_id": sub}).status_code == 403
            assert call("DELETE", f"/api/agent/v1/folders/{root}").status_code == 403
            # Still the same scope after the rename.
            assert call("GET", f"/api/agent/v1/notes/{mine['id']}", key=None).status_code == 200
            # A folder with something in it is refused; empty is deleted.
            assert call("DELETE", f"/api/agent/v1/folders/{sub}").status_code == 409
            gone = call("DELETE", f"/api/agent/v1/folders/{year}")
            assert gone.status_code == 200 and gone.json()["deleted"] is True, gone.text
            folders.remove(year)
            assert year not in {f["id"] for f in user.get("/api/folders").json()}
            assert call("DELETE", f"/api/agent/v1/folders/{other}").status_code == 404

            # ---- trash: recoverable by the user; no permanent delete ----
            key = str(uuid.uuid4())
            trashed = call("DELETE", f"/api/agent/v1/notes/{mine['id']}", key=key)
            assert trashed.status_code == 200 and trashed.json()["trashed"] is True, trashed.text
            assert call("DELETE", f"/api/agent/v1/notes/{mine['id']}", key=key).json()["replayed"] is True
            assert call("GET", f"/api/agent/v1/notes/{mine['id']}", key=None).status_code == 404
            assert call("DELETE", f"/api/agent/v1/notes/{mine['id']}?permanent=true").status_code == 404
            restored = user.post(f"/api/notes/{mine['id']}/restore")
            assert restored.status_code == 200 and restored.json()["content"] == edit["content"], restored.text
            assert call("DELETE", f"/api/agent/v1/notes/{secret['id']}").status_code == 404
            assert user.get(f"/api/notes/{secret['id']}").status_code == 200

            # ---- the record shows what was done; these kinds are not undone from the record ----
            writes = [w for w in user.get("/api/agent-writes").json() if w["note_id"] in (mine["id"], year, root)]
            kinds = {w["kind"] for w in writes}
            assert {"edit", "rename", "move", "trash", "folder_create", "folder_move", "folder_rename", "folder_delete"} <= kinds, kinds
            edit_write = next(w for w in writes if w["kind"] == "edit")
            assert user.post(f"/api/agent-writes/{edit_write['id']}/undo").status_code == 400

            # ---- the user widens the connection's folders: applies at once, same token ----
            assert call("GET", f"/api/agent/v1/notes/{secret['id']}", key=None).status_code == 404
            widened = user.patch(f"/api/agent-tokens/{connections[0]}", json={"folder_ids": [root, other]})
            assert widened.status_code == 200 and widened.json()["folder_ids"] == [root, other], widened.text
            assert call("GET", f"/api/agent/v1/notes/{secret['id']}", key=None).json()["content"] == "do not touch"
            assert user.patch(f"/api/agent-tokens/{connections[0]}", json={"folder_ids": []}).status_code == 422
            assert user.patch(f"/api/agent-tokens/{connections[0]}", json={"folder_ids": [str(uuid.uuid4())]}).status_code == 404
            assert ai.patch(f"/api/agent-tokens/{connections[0]}", json={"folder_ids": [other]}).status_code == 401
            narrowed = user.patch(f"/api/agent-tokens/{connections[0]}", json={"folder_ids": [root]})
            assert narrowed.status_code == 200, narrowed.text
            assert call("GET", f"/api/agent/v1/notes/{secret['id']}", key=None).status_code == 404

            # ---- the same through MCP ----
            def tool(name: str, arguments: dict) -> dict:
                r = ai.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}})
                assert r.status_code == 200, r.text
                return r.json()["result"]

            read = tool("read_note", {"note_id": mine["id"]})
            assert read["isError"] is False and read["structuredContent"]["content"] == edit["content"], read
            rev = read["structuredContent"]["revision"]
            refused = tool("update_note", {"note_id": mine["id"], "expected_revision": rev - 1, "content": "x", "request_id": "m1"})
            assert refused["isError"] is True and "409" in refused["content"][0]["text"], refused
            ok = tool("update_note", {"note_id": mine["id"], "expected_revision": rev, "content": "via mcp\n", "request_id": "m2"})
            assert ok["isError"] is False and ok["structuredContent"]["revision"] == rev + 1, ok
            assert tool("update_note", {"note_id": secret["id"], "expected_revision": 1, "content": "x", "request_id": "m3"})["isError"]
            t = tool("update_note", {"note_id": mine["id"], "expected_revision": rev + 1, "tags": [f"{prefix} new"], "request_id": "t1"})
            assert t["isError"] is False and t["structuredContent"]["tags"] == [f"{prefix} new"], t
            listed = tool("find_notes", {"query": "via mcp"})["structuredContent"]["notes"]
            assert listed[0]["tags"] == [f"{prefix} new"], listed
            for bad in ("x", [1]):
                assert tool("update_note", {"note_id": mine["id"], "expected_revision": rev + 1, "tags": bad, "request_id": "t2"})["isError"]
            kept = tool("update_note", {"note_id": mine["id"], "expected_revision": rev + 1, "content": "again\n", "tags": None, "request_id": "t3"})
            assert kept["structuredContent"]["tags"] == [f"{prefix} new"], kept
            f = tool("create_folder", {"name": "mcp folder", "request_id": "m4"})
            assert f["isError"] is False, f
            mcp_folder = f["structuredContent"]["id"]
            folders.append(mcp_folder)
            assert tool("update_folder", {"folder_id": mcp_folder, "name": "mcp renamed", "request_id": "m5"})["structuredContent"]["name"] == "mcp renamed"
            assert tool("delete_folder", {"folder_id": mcp_folder, "request_id": "m6"})["structuredContent"]["deleted"] is True
            folders.remove(mcp_folder)
            assert tool("delete_note", {"note_id": mine["id"], "request_id": "m7"})["structuredContent"]["trashed"] is True
            assert tool("read_note", {"note_id": mine["id"]})["isError"] is True

            print(
                "PASS: full access inside the folders (read, edit with revision check, tags, rename with links, move, trash, "
                "folders), nothing outside, given folder cannot be moved or deleted, retries replayed, REST and MCP"
            )
        finally:
            for connection_id in connections:
                user.delete(f"/api/agent-tokens/{connection_id}")
            for note_id in notes:
                user.delete(f"/api/notes/{note_id}", params={"permanent": "true"})
            user.delete("/api/notes/trash")
            for tag in user.get("/api/tags").json():
                if tag["name"].startswith(prefix):
                    user.delete(f"/api/tags/{tag['id']}")
            for folder_id in reversed(folders):
                user.delete(f"/api/folders/{folder_id}")


if __name__ == "__main__":
    main()
