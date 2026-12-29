"""Live test: creating with an id chosen by the device is safe to repeat.

A phone that loses the connection may never see the answer to a request the server did carry out.
It sends the same request again, and that must not make a second note, folder or tag.

Requires a running API. Run it against a throwaway database, not your notes.
"""
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        response = client.post(
            "/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"}
        )
        response.raise_for_status()
        client.headers["Authorization"] = f"Bearer {response.json()['access_token']}"
        prefix = f"ZZID {uuid.uuid4().hex[:8]}"

        def post(path: str, body: dict) -> dict:
            result = client.post(path, json=body)
            assert result.status_code == 200, result.text
            return result.json()

        folder_id, tag_id, note_id = (str(uuid.uuid4()) for _ in range(3))
        for path, body in (
            ("/api/folders", {"id": folder_id, "name": f"{prefix} folder"}),
            ("/api/tags", {"id": tag_id, "name": f"{prefix} tag"}),
        ):
            assert post(path, body)["id"] == body["id"]
            assert post(path, body)["id"] == body["id"]
            rows = client.get(path).json()
            assert sum(row["name"] == body["name"] for row in rows) == 1, path

        body = {"id": note_id, "title": prefix, "content": "first", "folder_id": folder_id, "tag_ids": [tag_id]}
        assert post("/api/notes", body)["id"] == note_id
        client.patch(f"/api/notes/{note_id}", json={"content": "edited since"}).raise_for_status()
        again = post("/api/notes", body)
        assert (again["id"], again["content"]) == (note_id, "edited since"), "a repeat must not undo later edits"
        assert [t["id"] for t in again["tags"]] == [tag_id]

        # Attachments: the same upload sent twice is one file, and notes can be fetched in a batch.
        file_id = str(uuid.uuid4())
        for _ in range(2):
            sent = client.post(
                f"/api/notes/{note_id}/attachments", data={"id": file_id}, files={"file": ("a.txt", b"hello", "text/plain")}
            )
            assert sent.status_code == 200 and sent.json()["id"] == file_id, sent.text
        batch = post("/api/sync/notes", {"ids": [note_id, str(uuid.uuid4())]})
        assert [(n["id"], len(n["attachments"])) for n in batch] == [(note_id, 1)]
        assert client.get(f"/api/attachments/{file_id}/download").content == b"hello"

        # Text saves and uploads to one note at the same moment used to deadlock in the database.
        def save_or_upload(i: int) -> int:
            if i % 2:
                return client.patch(f"/api/notes/{note_id}", json={"content": f"text {i}"}).status_code
            return client.post(f"/api/notes/{note_id}/attachments", files={"file": (f"{i}.txt", b"x", "text/plain")}).status_code

        with ThreadPoolExecutor(8) as pool:
            assert set(pool.map(save_or_upload, range(60))) == {200}

        client.delete(f"/api/notes/{note_id}").raise_for_status()
        assert post("/api/sync/notes", {"ids": [note_id]}) == [], "a trashed note is left out of the batch"
        assert post("/api/notes", body)["deleted_at"], "a repeat must not bring a trashed note back"
        assert client.get(f"/api/notes/{note_id}").status_code == 404

        # Without an id nothing changes: every request makes its own.
        plain = [post("/api/folders", {"name": f"{prefix} b"})["id"] for _ in range(2)]
        assert plain[0] != plain[1]

        client.delete(f"/api/notes/{note_id}", params={"permanent": "true"})
        for row_id in (folder_id, *plain):
            client.delete(f"/api/folders/{row_id}")
        for row in client.get("/api/tags").json():
            if row["name"].startswith(prefix):
                client.delete(f"/api/tags/{row['id']}")
    print("PASS: repeated creates with a device id")


if __name__ == "__main__":
    main()
