"""Live regression: trash (move, restore, delete for good, empty) and conflict copies.

- Deleting a note moves it to the trash: it disappears from lists, reads and saves (404),
  other devices are told through /sync/changes, and its name becomes free again.
- Restoring brings it back; if the name was taken meanwhile it gets a "(복원)" suffix.
- A save that cannot be merged with another device's change keeps the full text the
  client sent in a separate "(충돌 사본)" note instead of dropping it.

Requires a running API. Run it against a throwaway database, not your notes.
"""
import uuid

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        response = client.post(
            "/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"}
        )
        response.raise_for_status()
        client.headers["Authorization"] = f"Bearer {response.json()['access_token']}"
        prefix = f"ZZTR {uuid.uuid4().hex[:8]}"
        created: list[str] = []

        def note(title: str, content: str = "") -> dict:
            result = client.post("/api/notes", json={"title": title, "content": content})
            assert result.status_code == 200, result.text
            created.append(result.json()["id"])
            return result.json()

        def trash_ids() -> set[str]:
            return {n["id"] for n in client.get("/api/notes", params={"trash": "true"}).json()}

        def live_ids() -> set[str]:
            return {n["id"] for n in client.get("/api/notes").json()}

        try:
            # ---- trash ----
            seq = client.get("/api/sync/changes").json()["seq"]
            a = note(f"{prefix} A", "body")
            r = client.delete(f"/api/notes/{a['id']}")
            assert r.status_code == 200 and r.json()["deleted_at"], r.text
            assert client.get(f"/api/notes/{a['id']}").status_code == 404
            assert client.patch(f"/api/notes/{a['id']}", json={"content": "x"}).status_code == 404
            assert client.get(f"/api/notes/{a['id']}/versions").status_code == 404
            assert a["id"] in trash_ids() and a["id"] not in live_ids()
            changes = client.get("/api/sync/changes", params={"since": seq}).json()
            assert a["id"] in changes["deleted"], changes
            assert all(n["id"] != a["id"] for n in changes["notes"]), changes
            # Deleting it again without `permanent` finds nothing.
            assert client.delete(f"/api/notes/{a['id']}").status_code == 404

            # The name is free while the note is in the trash; restoring then needs a new name.
            twin = note(f"{prefix} A")
            seq = client.get("/api/sync/changes").json()["seq"]
            r = client.post(f"/api/notes/{a['id']}/restore")
            assert r.status_code == 200, r.text
            restored = r.json()
            assert restored["deleted_at"] is None and restored["content"] == "body"
            assert restored["title"] == f"{prefix} A (복원)", restored["title"]
            assert a["id"] in live_ids() and a["id"] not in trash_ids()
            changes = client.get("/api/sync/changes", params={"since": seq}).json()
            assert a["id"] not in changes["deleted"], changes
            assert any(n["id"] == a["id"] for n in changes["notes"]), changes
            assert client.post(f"/api/notes/{a['id']}/restore").status_code == 404

            # Without a name clash the original title comes back.
            b = note(f"{prefix} B")
            client.delete(f"/api/notes/{b['id']}")
            assert client.post(f"/api/notes/{b['id']}/restore").json()["title"] == f"{prefix} B"

            # Delete for good: from the trash, and directly.
            client.delete(f"/api/notes/{b['id']}")
            assert client.delete(f"/api/notes/{b['id']}", params={"permanent": "true"}).status_code == 200
            assert b["id"] not in trash_ids()
            assert client.post(f"/api/notes/{b['id']}/restore").status_code == 404
            assert client.delete(f"/api/notes/{twin['id']}", params={"permanent": "true"}).status_code == 200
            assert twin["id"] not in trash_ids() and twin["id"] not in live_ids()

            # Empty the trash.
            c = note(f"{prefix} C")
            client.delete(f"/api/notes/{c['id']}")
            r = client.delete("/api/notes/trash")
            assert r.status_code == 200 and r.json()["deleted"] >= 1, r.text
            assert trash_ids() == set()

            # ---- conflict copy ----
            base = "회의 메모\n\n결정 사항: 다음 주 화요일에 배포한다.\n담당: 지훈\n"
            theirs = "회의 메모\n\n(다른 기기) 이 문단은 통째로 지우고 표로 정리했다.\n| 항목 | 값 |\n| 배포 | 미정 |\n"
            mine = "회의 메모\n\n결정 사항: 다음 주 목요일 오후 3시에 배포하고, 롤백 계획을 먼저 쓴다.\n담당: 지훈\n"
            d = note(f"{prefix} D", base)
            stale = {"base_revision": d["revision"], "base_title": d["title"], "base_content": base}
            r = client.patch(f"/api/notes/{d['id']}", json={"content": theirs, **stale})
            assert r.status_code == 200 and r.json()["conflict_copy_title"] is None, r.text
            r = client.patch(f"/api/notes/{d['id']}", json={"content": mine, **stale})
            assert r.status_code == 200, r.text
            copy_title = r.json()["conflict_copy_title"]
            assert copy_title == f"{prefix} D (충돌 사본)", r.json()
            rows = [n for n in client.get("/api/notes").json() if n["title"] == copy_title]
            assert len(rows) == 1, rows
            created.append(rows[0]["id"])
            assert client.get(f"/api/notes/{rows[0]['id']}").json()["content"] == mine
            # Nothing of mine could be applied, so the note itself keeps the other device's text.
            assert r.json()["content"] == theirs, r.json()["content"]

            # A second unmergeable save gets its own numbered copy.
            r = client.patch(f"/api/notes/{d['id']}", json={"content": mine + "한 줄 더\n", **stale})
            assert r.json()["conflict_copy_title"] == f"{prefix} D (충돌 사본) 2", r.json()
            created.extend(n["id"] for n in client.get("/api/notes").json() if n["title"].endswith("(충돌 사본) 2"))

            # Edits in different places still merge without a copy.
            e = note(f"{prefix} E", "A\nB\nC")
            stale = {"base_revision": e["revision"], "base_title": e["title"], "base_content": "A\nB\nC"}
            client.patch(f"/api/notes/{e['id']}", json={"content": "new A\nB\nC", **stale})
            r = client.patch(f"/api/notes/{e['id']}", json={"content": "A\nB\nnew C", **stale})
            assert r.json()["content"] == "new A\nB\nnew C" and r.json()["conflict_copy_title"] is None, r.json()

            print(
                "PASS: trash hides notes and frees names, sync reports it, restore (with rename on clash), "
                "delete for good, empty trash; unmergeable saves keep a conflict copy, mergeable ones do not"
            )
        finally:
            for note_id in created:
                client.delete(f"/api/notes/{note_id}", params={"permanent": "true"})


if __name__ == "__main__":
    main()
