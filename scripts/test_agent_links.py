"""Live check of links through the AI connection: read_note lists linked notes both ways, find_notes ranks related
notes and gives a link that resolves, writes report broken links, and hidden notes never show up in any of it.

Requires a running API on a throwaway database (scripts/test-live.sh).
"""
import json
import os
import uuid

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as user, httpx.Client(base_url=BASE, timeout=30) as ai:
        login = user.post("/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"})
        login.raise_for_status()
        user.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        run = uuid.uuid4().hex[:8]
        notes, folders, connections = [], [], []

        def folder(name, parent=None):
            made = user.post("/api/folders", json={"name": name, "parent_id": parent}).raise_for_status().json()["id"]
            folders.append(made)
            return made

        def note(title, content="", folder_id=None):
            made = user.post("/api/notes", json={"title": title, "content": content, "folder_id": folder_id})
            notes.append(made.raise_for_status().json()["id"])
            return notes[-1]

        def connect(read_all):
            body = {"name": f"links {run}", "folder_ids": [philo], "read_all": read_all}
            made = user.post("/api/agent-tokens", json=body).raise_for_status().json()
            connections.append(made["id"])
            ai.headers["Authorization"] = f"Bearer {made['token']}"

        def tool(name, **arguments):
            call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
            result = ai.post("/mcp", json=call).raise_for_status().json()["result"]
            return result

        def ok(name, **arguments):
            result = tool(name, **arguments)
            assert result["isError"] is False, result
            return result["structuredContent"]

        def ids(rows):
            return [row["id"] for row in rows]

        try:
            top = folder(f"뇌/50% {run}")
            philo, daily, secret = folder("철학", top), folder("매일", top), folder(f"비밀 {run}", top)
            day = f"2026-12-31 목 {run}"
            plan = note(f"계획 {run}", "할 일", daily)
            hidden = note(f"숨은제목 {run}", f"영원회귀{run} [[/뇌%2F50%25 {run}/철학/{day}]]", secret)
            old = note(f"니체 {run}", f"영원회귀{run} 이야기\n둘째 줄", philo)
            today = note(
                day,
                f"[[니체 {run}]] [[니체 {run}|또]] [[계획 {run}]] [[숨은제목 {run}]] [[없는것 {run}]] [[{day}]]",
                philo,
            )
            diary = note(day, f"첫 줄\n- 오늘은 [[니체 {run}]] 를 읽음, 도겐{run}", daily)

            # ---- read everywhere: both directions, no self link, no duplicate ----
            connect(True)
            got = ok("read_note", note_id=today)
            assert ids(got["links_to"]) == [old, plan, hidden] and got["links_to_total"] == 3, got
            got = ok("read_note", note_id=old)
            assert set(ids(got["linked_from"])) == {today, diary} and got["linked_from_total"] == 2, got
            line = next(row for row in got["linked_from"] if row["id"] == diary)
            assert line["line"].startswith("- 오늘은") and line["folder"].endswith("/매일"), line

            # ---- related notes: more and rarer words first; the link leads to that one note ----
            found = ok("find_notes", any_of=[f"영원회귀{run}", f"도겐{run}", f"니체 {run}", " "])["notes"]
            assert ids(found)[0] == old and set(ids(found)) == {old, today, diary, hidden}, found
            assert found[0]["matched"] == [f"영원회귀{run}", f"니체 {run}"] and "tail" not in found[0], found[0]
            assert found[0]["lines"] == [f"영원회귀{run} 이야기"], found[0]
            links = {row["id"]: row["link"] for row in found}
            assert links[today] != links[diary], links
            assert ok("find_notes", query=f"영원회귀{run}")["notes"][0]["link"]
            rest = ai.get("/api/agent/v1/notes", params={"any_of": [f"도겐{run}", f"영원회귀{run}"]}).json()
            assert set(ids(rest)) == {diary, old, hidden}, rest
            # An app that cached the tool list before any_of existed sends the list as text.
            for words in (json.dumps([f"도겐{run}", f"영원회귀{run}"]), f"도겐{run}, 영원회귀{run}"):
                assert set(ids(ok("find_notes", any_of=words)["notes"])) == {diary, old, hidden}, words
            assert tool("find_notes", any_of=[1])["isError"] and tool("find_notes", any_of=["x" * 101])["isError"]
            assert tool("find_notes", any_of=[f"w{i}" for i in range(13)])["isError"]

            # ---- writing: a copied link works even for a title used twice; a broken one is reported ----
            loose = note(f"최상위 {run}")
            root_link = ok("read_note", note_id=loose)["link"]
            made = ok(
                "create_note", title=f"새 노트 {run}", content=f"{links[diary]} {root_link}", folder_id=philo, request_id=f"a{run}"
            )
            notes.append(made["id"])
            assert "unresolved_links" not in made, made
            assert ids(ok("read_note", note_id=made["id"])["links_to"]) == [diary, loose]
            shown = {tuple(link) for link in user.get("/api/graph").raise_for_status().json()["links"]}
            assert {(made["id"], diary), (made["id"], loose)} <= shown
            more = ok("append_to_note", note_id=made["id"], content=f"[[오타 {run}]]", request_id=f"b{run}")
            assert more["unresolved_links"] == [f"오타 {run}"], more
            # An edit reports only the links it added.
            edit = {"note_id": made["id"], "expected_revision": more["revision"], "request_id": f"c{run}"}
            changed = ok("update_note", content=f"[[오타 {run}]] [[오타 둘 {run}]]", **edit)
            assert changed["unresolved_links"] == [f"오타 둘 {run}"], changed

            # ---- a hidden note looks exactly like a missing one ----
            def check_hidden(visible):
                got = ok("read_note", note_id=today)
                assert ids(got["links_to"]) == visible and got["links_to_total"] == len(visible), got
                assert hidden not in json.dumps(ok("find_notes", any_of=[f"영원회귀{run}", f"숨은제목 {run}"]))
                assert hidden not in json.dumps(got) and got["linked_from_total"] == 0, got
                text = f"[[숨은제목 {run}]] [[없는것 {run}]]"
                made = ok("create_note", title=f"확인 {run}", content=text, folder_id=philo, request_id=uuid.uuid4().hex)
                notes.append(made["id"])
                assert made["unresolved_links"] == [f"숨은제목 {run}", f"없는것 {run}"], made

            if os.environ.get("DATABASE_URL"):
                from sqlalchemy import create_engine, text

                assert ids(ok("read_note", note_id=today)["linked_from"]) == [hidden]
                engine = create_engine(os.environ["DATABASE_URL"])
                with engine.begin() as conn:
                    lock = "update folders set metadata_json = metadata_json || '{\"locked\": true}' where id = :id"
                    conn.execute(text(lock), {"id": secret})
                check_hidden([old, plan])
                with engine.begin() as conn:
                    conn.execute(text(lock.replace("true", "false")), {"id": secret})
                engine.dispose()
            connect(False)
            check_hidden([old])
            print("PASS: links both ways, related notes, copyable links, broken links reported, hidden notes stay hidden")
        finally:
            for connection_id in connections:
                user.delete(f"/api/agent-tokens/{connection_id}")
            for note_id in notes:
                user.delete(f"/api/notes/{note_id}", params={"permanent": "true"})
            for folder_id in reversed(folders):
                user.delete(f"/api/folders/{folder_id}")


if __name__ == "__main__":
    main()
