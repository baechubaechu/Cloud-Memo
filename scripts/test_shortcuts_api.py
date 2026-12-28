"""Exercise shortcut settings and their conflicts with template shortcuts on the disposable local API."""
import uuid

import httpx


def main():
    with httpx.Client(base_url="http://localhost:8000", timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234"})
        login.raise_for_status()
        client.headers["Authorization"] = "Bearer " + login.json()["access_token"]
        before = client.get("/api/shortcuts").raise_for_status().json()
        name = "shortcut-test-" + uuid.uuid4().hex[:8]
        template = None

        def put(*shortcuts):
            return client.put("/api/shortcuts", json={"shortcuts": list(shortcuts)})

        def saved():
            return client.get("/api/shortcuts").raise_for_status().json()["shortcuts"]

        try:
            note = {"shortcut": "Mod+Shift+Enter", "note_id": str(uuid.uuid4())}
            today = {"shortcut": "Shift+Enter", "command": "today-note"}
            put(note, today).raise_for_status()
            assert [{k: v for k, v in b.items() if v is not None} for b in saved()] == [note, today]
            assert put(note, {**today, "shortcut": note["shortcut"]}).status_code == 409
            for bad in [{"shortcut": "Mod+KeyZ", "command": "x"}, {"shortcut": "Alt+Enter"}, {**note, "command": "x"}, {"shortcut": "Alt+Enter", "command": "X y"}]:
                assert put(bad).status_code == 422, bad
            assert len(saved()) == 2

            body = {"name": name, "shortcut": note["shortcut"]}
            assert client.post("/api/templates", json=body).status_code == 409
            assert client.post("/api/templates", json={**body, "shortcut": "Shift+Enter"}).status_code == 409
            # The daily template takes over the key of "open today's note".
            created = client.post("/api/templates", json={**body, "shortcut": "Shift+Enter", "daily": True}).raise_for_status().json()
            template = next(t["id"] for t in created["templates"] if t["name"] == name)
            assert [b["shortcut"] for b in saved()] == ["Mod+Shift+Enter"]
            taken = put(today)
            assert taken.status_code == 409 and name in taken.json()["detail"]
            # Saving a template without a key leaves the command's key alone.
            client.put(f"/api/templates/{template}", json={"name": name, "daily": True}).raise_for_status()
            put(today).raise_for_status()
            client.put(f"/api/templates/{template}", json={"name": name, "daily": True}).raise_for_status()
            assert len(saved()) == 1
            print("PASS: shortcut storage, validation, conflicts with templates, daily template takeover")
        finally:
            if template:
                client.delete(f"/api/templates/{template}").raise_for_status()
            client.put("/api/shortcuts", json=before).raise_for_status()


if __name__ == "__main__":
    main()
