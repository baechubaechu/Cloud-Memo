"""Live regression: the AI write channel (HTTPS API, MCP layer, OAuth).

Covers the acceptance list for the channel:
- the user edits the top of a note while an AI appends to the end: both stay
- edits made offline (an unsent draft with an old base) are merged with what the AI wrote
- the same request sent twice creates one note
- writes outside the allowed folders, and any edit/delete, are refused
- a revoked connection stops working at once
- undoing an AI batch leaves the user's text alone
plus limits, the request log, the MCP tools and the OAuth flow.

Requires a running API on a throwaway database (scripts/test-live.sh).
"""
import base64
import hashlib
import re
import secrets
import uuid

import httpx

BASE = "http://localhost:8000"


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as user, httpx.Client(base_url=BASE, timeout=30) as ai:
        login = user.post("/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"})
        login.raise_for_status()
        app_token = login.json()["access_token"]
        user.headers["Authorization"] = f"Bearer {app_token}"
        prefix = f"ZZAI {uuid.uuid4().hex[:8]}"
        notes: list[str] = []
        folders: list[str] = []
        connections: list[str] = []

        def folder(name: str, parent: str | None = None) -> str:
            r = user.post("/api/folders", json={"name": f"{prefix} {name}", "parent_id": parent})
            r.raise_for_status()
            folders.append(r.json()["id"])
            return r.json()["id"]

        def connection(name: str, folder_ids: list[str]) -> tuple[str, str]:
            r = user.post("/api/agent-tokens", json={"name": f"{prefix} {name}", "folder_ids": folder_ids})
            assert r.status_code == 200, r.text
            connections.append(r.json()["id"])
            assert r.json()["token"].startswith("cma_")
            return r.json()["id"], r.json()["token"]

        def user_note(title: str, content: str, folder_id: str | None) -> dict:
            r = user.post("/api/notes", json={"title": f"{prefix} {title}", "content": content, "folder_id": folder_id})
            r.raise_for_status()
            notes.append(r.json()["id"])
            return r.json()

        def get(note_id: str) -> dict:
            return user.get(f"/api/notes/{note_id}").json()

        def agent_post(token: str, path: str, body: dict, key: str | None) -> httpx.Response:
            headers = bearer(token)
            if key is not None:
                headers["Idempotency-Key"] = key
            return ai.post(path, json=body, headers=headers)

        try:
            allowed = folder("allowed")
            sub = folder("sub", allowed)
            other = folder("other")
            conn_id, token = connection("writer", [allowed])

            # ---- auth separation ----
            assert ai.get("/api/agent/v1/notes").status_code == 401
            assert ai.get("/api/agent/v1/notes", headers=bearer(app_token)).status_code == 401
            assert ai.get("/api/notes", headers=bearer(token)).status_code == 401
            # The list of connections never shows a token again.
            assert token not in user.get("/api/agent-tokens").text

            # ---- read: only allowed folders, only a tail ----
            inside = user_note("inside", "x" * 2000 + "TAIL", sub)
            outside = user_note("outside", "secret", other)
            root_note = user_note("root", "root body", None)
            found = ai.get("/api/agent/v1/notes", headers=bearer(token)).json()
            ids = {n["id"] for n in found}
            assert inside["id"] in ids and outside["id"] not in ids and root_note["id"] not in ids, found
            row = next(n for n in found if n["id"] == inside["id"])
            assert len(row["tail"]) == 500 and row["tail"].endswith("TAIL") and "content" not in row
            assert ai.get("/api/agent/v1/notes", params={"folder_id": other}, headers=bearer(token)).status_code == 403
            paths = [f["path"] for f in ai.get("/api/agent/v1/folders", headers=bearer(token)).json()]
            assert len(paths) == 2 and all(prefix in p for p in paths), paths

            # ---- create: idempotent, numbered titles, tags, scope ----
            body = {"title": f"{prefix} weekly", "content": "# news\n", "tags": ["AI뉴스", "#weekly"]}
            assert agent_post(token, "/api/agent/v1/notes", body, None).status_code == 422
            key = f"weekly-{uuid.uuid4()}"
            first = agent_post(token, "/api/agent/v1/notes", body, key)
            assert first.status_code == 200 and first.json()["replayed"] is False, first.text
            created_id = first.json()["id"]
            notes.append(created_id)
            again = agent_post(token, "/api/agent/v1/notes", body, key)
            assert again.status_code == 200 and again.json()["id"] == created_id and again.json()["replayed"] is True
            same_title = [n for n in user.get("/api/notes").json() if n["title"] == f"{prefix} weekly"]
            assert len(same_title) == 1, same_title
            assert agent_post(token, "/api/agent/v1/notes", {**body, "content": "different"}, key).status_code == 409
            made = get(created_id)
            assert made["folder_id"] == allowed and made["content"] == "# news\n"
            assert sorted(t["name"] for t in made["tags"]) == ["AI뉴스", "weekly"], made["tags"]
            second = agent_post(token, "/api/agent/v1/notes", body, f"weekly-{uuid.uuid4()}")
            assert second.json()["title"] == f"{prefix} weekly 2", second.text
            notes.append(second.json()["id"])
            in_sub = agent_post(token, "/api/agent/v1/notes", {**body, "folder_id": sub}, str(uuid.uuid4()))
            assert in_sub.status_code == 200, in_sub.text
            notes.append(in_sub.json()["id"])
            for bad in (other, str(uuid.uuid4())):
                r = agent_post(token, "/api/agent/v1/notes", {**body, "folder_id": bad}, str(uuid.uuid4()))
                assert r.status_code == 403, r.text
            big = agent_post(token, "/api/agent/v1/notes", {"title": "big", "content": "가" * 200_001}, str(uuid.uuid4()))
            assert big.status_code == 413, big.status_code

            # ---- changing a note needs a request key; the app's own API stays closed (see test_agent_full_access) ----
            for method in ("PATCH", "DELETE"):
                r = ai.request(method, f"/api/agent/v1/notes/{created_id}", json={"content": "x"}, headers=bearer(token))
                assert r.status_code == 422, (method, r.status_code)
            assert get(created_id)["content"] == "# news\n"
            assert ai.put(f"/api/agent/v1/notes/{created_id}", json={"content": "x"}, headers=bearer(token)).status_code == 405
            assert ai.delete(f"/api/notes/{created_id}", headers=bearer(token)).status_code == 401

            # ---- append while the user types at the top: both stay ----
            base = "제목 줄\n\n둘째 문단\n"
            typing = user_note("typing", base, allowed)
            r = agent_post(token, f"/api/agent/v1/notes/{typing['id']}/append", {"content": "## AI 가 덧붙임\n- 한 줄"}, "ap-1")
            assert r.status_code == 200 and r.json()["revision"] == typing["revision"] + 1, r.text
            assert agent_post(token, f"/api/agent/v1/notes/{typing['id']}/append", {"content": "## AI 가 덧붙임\n- 한 줄"}, "ap-1").json()["replayed"]
            # The app still holds the old revision and saves an edit to the first line.
            saved = user.patch(
                f"/api/notes/{typing['id']}",
                json={
                    "content": "제목 줄 (사용자가 고침)\n\n둘째 문단\n",
                    "base_revision": typing["revision"],
                    "base_title": typing["title"],
                    "base_content": base,
                },
            )
            assert saved.status_code == 200 and saved.json()["conflict_copy_title"] is None, saved.text
            merged = saved.json()["content"]
            assert merged == "제목 줄 (사용자가 고침)\n\n둘째 문단\n## AI 가 덧붙임\n- 한 줄\n", repr(merged)

            # ---- an offline draft (old base) pushed after two AI appends: everything stays ----
            offline_base = "첫 줄\n가운데\n끝 줄"
            offline = user_note("offline", offline_base, allowed)
            for i in (1, 2):
                r = agent_post(token, f"/api/agent/v1/notes/{offline['id']}/append", {"content": f"AI {i}"}, f"off-{i}")
                assert r.status_code == 200, r.text
            pushed = user.patch(
                f"/api/notes/{offline['id']}",
                json={
                    "title": offline["title"],
                    "content": "첫 줄\n가운데 (오프라인에서 고침)\n끝 줄",
                    "base_revision": offline["revision"],
                    "base_title": offline["title"],
                    "base_content": offline_base,
                },
            )
            assert pushed.status_code == 200, pushed.text
            assert pushed.json()["content"] == "첫 줄\n가운데 (오프라인에서 고침)\n끝 줄\nAI 1\nAI 2\n", repr(pushed.json()["content"])
            assert pushed.json()["conflict_copy_title"] is None
            # Other devices hear about AI writes through the normal sync feed.
            seq = user.get("/api/sync/changes").json()["seq"]
            agent_post(token, f"/api/agent/v1/notes/{offline['id']}/append", {"content": "AI 3"}, "off-3")
            changed = user.get("/api/sync/changes", params={"since": seq}).json()
            assert any(n["id"] == offline["id"] for n in changed["notes"]), changed

            # ---- append scope ----
            for target in (outside["id"], root_note["id"], str(uuid.uuid4())):
                r = agent_post(token, f"/api/agent/v1/notes/{target}/append", {"content": "x"}, str(uuid.uuid4()))
                assert r.status_code == 404, (target, r.status_code)
            assert get(outside["id"])["content"] == "secret"
            assert agent_post(token, f"/api/agent/v1/notes/{typing['id']}/append", {"content": "  \n"}, str(uuid.uuid4())).status_code == 422
            trashed = user_note("trashed", "t", allowed)
            user.delete(f"/api/notes/{trashed['id']}")
            assert agent_post(token, f"/api/agent/v1/notes/{trashed['id']}/append", {"content": "x"}, str(uuid.uuid4())).status_code == 404

            # ---- undo a batch: the user's text is untouched ----
            writes = user.get("/api/agent-writes").json()
            mine = [w for w in writes if w["token_id"] == conn_id]
            assert all(w["token_name"] == f"{prefix} writer" for w in mine)
            ap1 = next(w for w in mine if w["note_id"] == typing["id"])
            undone = user.post(f"/api/agent-writes/{ap1['id']}/undo")
            assert undone.status_code == 200 and undone.json()["undone_at"], undone.text
            assert get(typing["id"])["content"] == "제목 줄 (사용자가 고침)\n\n둘째 문단\n"
            assert user.post(f"/api/agent-writes/{ap1['id']}/undo").status_code == 409
            assert "ai_undo" in [v["reason"] for v in user.get(f"/api/notes/{typing['id']}/versions").json()]
            # If the user rewrote what the AI appended, undo refuses and changes nothing.
            edited = get(offline["id"])
            changed_body = edited["content"].replace("AI 2", "AI 2 (내가 고침)")
            user.patch(f"/api/notes/{offline['id']}", json={"content": changed_body, "base_revision": edited["revision"], "base_content": edited["content"]})
            off2 = next(w for w in mine if w["note_id"] == offline["id"] and w["excerpt"] == "AI 2")
            assert user.post(f"/api/agent-writes/{off2['id']}/undo").status_code == 409
            assert get(offline["id"])["content"] == changed_body
            # Undoing a note the AI created moves it to the trash; not if someone added to it.
            create_write = next(w for w in mine if w["note_id"] == created_id)
            assert user.post(f"/api/agent-writes/{create_write['id']}/undo").status_code == 200
            assert user.get(f"/api/notes/{created_id}").status_code == 404
            assert created_id in {n["id"] for n in user.get("/api/notes", params={"trash": "true"}).json()}
            grown_id = second.json()["id"]
            agent_post(token, f"/api/agent/v1/notes/{grown_id}/append", {"content": "more"}, str(uuid.uuid4()))
            grown_write = next(w for w in mine if w["note_id"] == grown_id and w["kind"] == "create")
            assert user.post(f"/api/agent-writes/{grown_write['id']}/undo").status_code == 409
            assert user.get(f"/api/notes/{grown_id}").status_code == 200

            # ---- request log: refusals are there, tokens are not ----
            log = user.get("/api/agent-log", params={"limit": 500})
            assert log.status_code == 200 and token not in log.text
            statuses = {(row["action"], row["status"]) for row in log.json()}
            assert {("create", 200), ("create", 403), ("create", 413), ("append", 404), ("find", 403)} <= statuses, statuses

            # ---- MCP: the same three operations through the same functions ----
            _, mcp_token = connection("mcp", [allowed])
            calls = iter(range(1, 1000))

            def rpc(method: str, params: dict | None = None, auth: str | None = mcp_token) -> httpx.Response:
                message = {"jsonrpc": "2.0", "id": next(calls), "method": method}
                if params is not None:
                    message["params"] = params
                headers = {"Accept": "application/json, text/event-stream"}
                if auth:
                    headers.update(bearer(auth))
                return ai.post("/mcp", json=message, headers=headers)

            denied = rpc("tools/list", auth=None)
            assert denied.status_code == 401 and "resource_metadata=" in denied.headers["WWW-Authenticate"], denied.headers
            assert rpc("tools/list", auth=app_token).status_code == 401
            init = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}})
            assert init.status_code == 200 and init.json()["result"]["protocolVersion"] == "2025-06-18", init.text
            assert "tools" in init.json()["result"]["capabilities"]
            future = rpc("initialize", {"protocolVersion": "2099-01-01", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}})
            assert future.json()["result"]["protocolVersion"] != "2099-01-01"
            note = ai.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}, headers=bearer(mcp_token))
            assert note.status_code == 202 and not note.content
            assert ai.get("/mcp", headers=bearer(mcp_token)).status_code == 405
            tools = rpc("tools/list").json()["result"]["tools"]
            assert sorted(t["name"] for t in tools) == [
                "append_to_note", "create_folder", "create_note", "delete_folder", "delete_note",
                "find_notes", "read_note", "update_folder", "update_note",
            ], tools
            assert rpc("no/such").json()["error"]["code"] == -32601

            def tool(name: str, arguments: dict) -> dict:
                r = rpc("tools/call", {"name": name, "arguments": arguments})
                assert r.status_code == 200, r.text
                return r.json()["result"]

            args = {"title": f"{prefix} via mcp", "content": "철학 노트\n", "request_id": "mcp-create-1"}
            made = tool("create_note", args)
            assert made["isError"] is False, made
            mcp_note = made["structuredContent"]["id"]
            notes.append(mcp_note)
            assert tool("create_note", args)["structuredContent"]["id"] == mcp_note
            assert len([n for n in user.get("/api/notes").json() if n["title"] == f"{prefix} via mcp"]) == 1
            added = tool("append_to_note", {"note_id": mcp_note, "content": "Q. 질문\nA. 답", "request_id": "mcp-append-1"})
            assert added["isError"] is False, added
            assert get(mcp_note)["content"] == "철학 노트\nQ. 질문\nA. 답\n"
            listed = tool("find_notes", {"query": "via mcp"})["structuredContent"]
            assert [n["id"] for n in listed["notes"]] == [mcp_note] and listed["folders"], listed
            for refused in (
                tool("create_note", {**args, "folder_id": other, "request_id": "mcp-x"}),
                tool("append_to_note", {"note_id": outside["id"], "content": "x", "request_id": "mcp-y"}),
                tool("append_to_note", {"note_id": mcp_note, "content": "x"}),
                tool("delete_note", {"note_id": mcp_note}),
            ):
                assert refused["isError"] is True, refused
            assert get(outside["id"])["content"] == "secret"

            # ---- OAuth (for apps that cannot take a pasted token) ----
            meta = ai.get("/.well-known/oauth-protected-resource").json()
            assert meta["resource"].endswith("/mcp") and meta["authorization_servers"], meta
            server = ai.get("/.well-known/oauth-authorization-server").json()
            assert server["code_challenge_methods_supported"] == ["S256"], server
            redirect = "https://client.example/callback"
            assert ai.post("/oauth/register", json={"redirect_uris": ["http://evil.example/cb"]}).status_code == 400
            client = ai.post("/oauth/register", json={"redirect_uris": [redirect], "client_name": f"{prefix} app"})
            assert client.status_code == 201, client.text
            client_id = client.json()["client_id"]
            oauth_conn, _ = connection("oauth", [allowed])
            verifier = secrets.token_urlsafe(48)
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
            query = {
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": redirect,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": "st-1",
            }
            page = ai.get("/oauth/authorize", params=query)
            assert page.status_code == 200 and f"{prefix} app" in page.text
            assert f"{prefix} oauth" not in page.text  # connections are listed only after the password
            assert ai.get("/oauth/authorize", params={**query, "redirect_uri": "https://other.example/cb"}).status_code == 400
            assert ai.get("/oauth/authorize", params={**query, "code_challenge_method": "plain"}).status_code == 400
            def approve():
                choose = ai.post("/oauth/authorize", data={**query, "password": "1234"})
                assert choose.status_code == 200 and f"{prefix} oauth" in choose.text and "code=" not in choose.text
                ticket = re.search(r'name="ticket" value="([^"]+)"', choose.text).group(1)
                # The ticket belongs to this one request.
                other = {**query, "code_challenge": "x" * 43}
                assert ai.post("/oauth/authorize", data={**other, "ticket": ticket, "connection": oauth_conn}).status_code == 401
                return ai.post("/oauth/authorize", data={**query, "ticket": ticket, "connection": oauth_conn})

            wrong = ai.post("/oauth/authorize", data={**query, "password": "nope"})
            assert wrong.status_code == 401 and "code=" not in wrong.text
            approved = approve()
            assert approved.status_code == 200, approved.text
            target = re.search(r'content="0;url=([^"]+)"', approved.text).group(1).replace("&amp;", "&")
            assert target.startswith(redirect + "?") and "state=st-1" in target, target
            code = re.search(r"code=([^&]+)", target).group(1)
            form = {"grant_type": "authorization_code", "client_id": client_id, "redirect_uri": redirect, "code": code}
            assert ai.post("/oauth/token", data={**form, "code_verifier": "wrong"}).json()["error"] == "invalid_grant"
            # A code works once, even after a failed attempt.
            assert ai.post("/oauth/token", data={**form, "code_verifier": verifier}).json()["error"] == "invalid_grant"
            approved = approve()
            code = re.search(r"code=([^&\"]+)", approved.text).group(1)
            issued = ai.post("/oauth/token", data={**form, "code": code, "code_verifier": verifier})
            assert issued.status_code == 200 and issued.json()["access_token"].startswith("cmo_"), issued.text
            access, refresh = issued.json()["access_token"], issued.json()["refresh_token"]
            assert rpc("tools/list", auth=access).status_code == 200
            assert ai.get("/api/agent/v1/folders", headers=bearer(access)).status_code == 200
            rotated = ai.post("/oauth/token", data={"grant_type": "refresh_token", "client_id": client_id, "refresh_token": refresh})
            assert rotated.status_code == 200, rotated.text
            assert rpc("tools/list", auth=access).status_code == 401
            assert rpc("tools/list", auth=rotated.json()["access_token"]).status_code == 200
            assert ai.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": refresh}).json()["error"] == "invalid_grant"
            # Cutting the connection in the app kills its OAuth tokens too.
            assert user.delete(f"/api/agent-tokens/{oauth_conn}").status_code == 200
            assert rpc("tools/list", auth=rotated.json()["access_token"]).status_code == 401
            dead = ai.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": rotated.json()["refresh_token"]})
            assert dead.json()["error"] == "invalid_grant"

            # ---- revoke: refused from the very next request ----
            assert ai.get("/api/agent/v1/notes", headers=bearer(token)).status_code == 200
            assert user.delete(f"/api/agent-tokens/{conn_id}").status_code == 200
            assert ai.get("/api/agent/v1/notes", headers=bearer(token)).status_code == 401
            r = agent_post(token, f"/api/agent/v1/notes/{typing['id']}/append", {"content": "after revoke"}, str(uuid.uuid4()))
            assert r.status_code == 401 and "after revoke" not in get(typing["id"])["content"]

            # ---- rate limit (its own connection so other checks are not throttled) ----
            _, busy = connection("busy", [allowed])
            codes = [ai.get("/api/agent/v1/folders", headers=bearer(busy)).status_code for _ in range(62)]
            assert codes[:60] == [200] * 60 and codes[60] == 429, codes
            limited = ai.get("/api/agent/v1/folders", headers=bearer(busy))
            assert limited.status_code == 429 and int(limited.headers["Retry-After"]) >= 1

            print(
                "PASS: scoped read, idempotent create, append merged with live and offline user edits, no edit/delete, "
                "undo keeps user text, revoke, limits, log, MCP tools, OAuth with PKCE and rotation"
            )
        finally:
            for connection_id in connections:
                user.delete(f"/api/agent-tokens/{connection_id}")
            for note_id in notes:
                user.delete(f"/api/notes/{note_id}", params={"permanent": "true"})
            user.delete("/api/notes/trash")
            for folder_id in reversed(folders):
                user.delete(f"/api/folders/{folder_id}")


if __name__ == "__main__":
    main()
