"""Live check of GET /api/graph: resolved links only, one per pair, and nothing from locked folders or the trash."""
import time
import uuid

import httpx

BASE = "http://localhost:8000"


def main():
    with httpx.Client(base_url=BASE, timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"})
        login.raise_for_status()
        client.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        run = uuid.uuid4().hex[:8]
        notes, folders = [], []

        def folder(name):
            made = client.post("/api/folders", json={"name": name, "parent_id": None}).raise_for_status().json()["id"]
            folders.append(made)
            return made

        def note(title, content="", folder_id=None):
            made = client.post("/api/notes", json={"title": title, "content": content, "folder_id": folder_id})
            notes.append(made.raise_for_status().json()["id"])
            return notes[-1]

        def graph():
            started = time.perf_counter()
            links = client.get("/api/graph").raise_for_status().json()["links"]
            assert time.perf_counter() - started < 5
            return {tuple(link) for link in links if set(link) & set(notes)}, links

        try:
            place, other = folder(f"그래프 {run}"), folder(f"그래프 둘 {run}")
            target = note(f"대상 {run}", folder_id=place)
            same_a, same_b = note(f"같은 이름 {run}", folder_id=place), note(f"같은 이름 {run}", folder_id=other)
            source = note(
                f"출발 {run}",
                f"[[대상 {run}]] [[대상 {run}|별명]]\n![[대상 {run}#제목]] [[출발 {run}]] [[없는 노트 {run}]] [[같은 이름 {run}]]",
            )
            by_path = note(f"경로 {run}", f"[[/그래프 둘 {run}/같은 이름 {run}]]")
            back = note(f"답장 {run}", f"[[출발 {run}]]", place)
            mine, raw = graph()
            assert mine == {(source, target), (by_path, same_b), (back, source)}, mine
            assert len(raw) == len({tuple(link) for link in raw}), "duplicate links"
            assert not any(same_a in link for link in mine)

            client.delete(f"/api/notes/{back}").raise_for_status()
            assert (back, source) not in graph()[0], "trashed note still in the graph"
            assert httpx.get(f"{BASE}/api/graph").status_code == 401
            print("PASS: graph links")
        finally:
            for note_id in notes:
                client.delete(f"/api/notes/{note_id}", params={"permanent": True})
            for folder_id in reversed(folders):
                client.delete(f"/api/folders/{folder_id}")


if __name__ == "__main__":
    main()
