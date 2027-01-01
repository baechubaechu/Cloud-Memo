"""Live regression: many notes move into a folder with one request.

Requires a running API on a throwaway database. Cleans up after itself.
"""
import uuid

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234"})
        login.raise_for_status()
        client.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        tag = f"mv{uuid.uuid4().hex[:8]}"
        folders: list[str] = []
        notes: list[str] = []

        def ok(response: httpx.Response):
            assert response.status_code == 200, (response.request.url, response.status_code, response.text)
            return response.json()

        def folder(name: str, parent: str | None = None) -> str:
            folders.append(ok(client.post("/api/folders", json={"name": f"{name} {tag}", "parent_id": parent}))["id"])
            return folders[-1]

        def note(title: str, place: str | None, content: str = "본문") -> str:
            notes.append(ok(client.post("/api/notes", json={"title": title, "content": content, "folder_id": place}))["id"])
            return notes[-1]

        def get(note_id: str) -> dict:
            return ok(client.get(f"/api/notes/{note_id}"))

        def move(ids: list[str], place: str | None) -> dict:
            return ok(client.post("/api/notes/move", json={"note_ids": ids, "folder_id": place}))

        try:
            daily = folder("daily")
            month = folder("month", daily)
            path = f"/daily {tag}/month {tag}"
            many = [note(f"{tag}-{i}", daily) for i in range(1, 31)]
            # 1번은 2번을, 바깥 노트는 1번(이름으로)과 3번(경로와 별칭으로)과 옮기지 않는 노트를 가리킨다.
            ok(client.patch(f"/api/notes/{many[0]}", json={"content": f"[[{tag}-2]]"}))
            stay = note(f"{tag}-stay", daily)
            hub = note(f"{tag}-hub", None, f"[[{tag}-1]] [[/daily {tag}/{tag}-3|셋]] [[{tag}-stay]]")
            # 제목을 고치는 중이라 링크에 아직 반영하지 않은 이름도 옮길 때 함께 반영된다.
            hub2 = note(f"{tag}-hub2", None, f"[[{tag}-4]]")
            ok(client.patch(f"/api/notes/{many[3]}", json={"title": f"{tag}-four", "update_links": False}))
            before = get(many[5])
            seq = ok(client.get("/api/sync/changes"))["seq"]

            result = move([*many, many[0]], month)
            assert set(result["moved"]) == set(many) and result["failed"] == [], result
            assert result["updated_link_note_count"] == 3, result
            assert all(get(i)["folder_id"] == month for i in many) and get(stay)["folder_id"] == daily
            assert get(hub)["content"] == f"[[{path}/{tag}-1]] [[{path}/{tag}-3|셋]] [[{tag}-stay]]", get(hub)["content"]
            assert get(hub2)["content"] == f"[[{path}/{tag}-four]]", get(hub2)["content"]
            assert get(many[0])["content"] == f"[[{path}/{tag}-2]]", get(many[0])["content"]
            assert [v["reason"] for v in ok(client.get(f"/api/notes/{hub}/versions"))] == ["before_link_update"]
            after = get(many[5])
            assert (after["revision"], after["content"]) == (before["revision"], before["content"])
            # 다른 기기에도 전부 알린다.
            changed = {n["id"] for n in ok(client.get("/api/sync/changes", params={"since": seq}))["notes"]}
            assert {*many, hub, hub2} <= changed

            # 답을 못 받아 같은 요청을 다시 보내도 그대로다.
            again = move(many, month)
            assert set(again["moved"]) == set(many) and again["updated_link_note_count"] is None, again

            # 같은 이름이 있거나 이미 지운 노트만 남고 나머지는 옮겨진다. 묶음 안에서 겹쳐도 하나만 간다.
            same = note(f"{tag}-7", daily)
            twins = [note(f"{tag}-twin", daily), note(f"{tag}-TWIN ", None)]
            gone = note(f"{tag}-gone", daily)
            ok(client.delete(f"/api/notes/{gone}"))
            result = move([same, stay, *twins, gone], month)
            assert result["moved"] == [stay, twins[0]], result
            assert [f["id"] for f in result["failed"]] == [same, twins[1], gone], result
            assert result["failed"][0]["title"] == f"{tag}-7" and "같은 이름" in result["failed"][0]["detail"]
            assert get(same)["folder_id"] == daily and get(twins[1])["folder_id"] is None

            assert move([many[0]], None)["moved"] == [many[0]] and get(many[0])["folder_id"] is None
            bad = client.post("/api/notes/move", json={"note_ids": [many[1]], "folder_id": str(uuid.uuid4())})
            assert bad.status_code == 404 and get(many[1])["folder_id"] == month
            assert client.post("/api/notes/move", json={"note_ids": [many[1]]}).status_code == 422, "폴더를 빠뜨린 요청은 루트가 아니다"
            print("PASS: many notes move at once, links follow, the ones that cannot move are named")
        finally:
            for note_id in notes:
                client.delete(f"/api/notes/{note_id}", params={"permanent": True})
            for folder_id in reversed(folders):
                client.delete(f"/api/folders/{folder_id}")


if __name__ == "__main__":
    main()
