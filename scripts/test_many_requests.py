"""Live regression: a burst of parallel requests must not starve the database pool.

The web app can ask for hundreds of notes at once. With fewer database connections
than worker threads, requests holding a connection waited for a thread while requests
holding a thread waited for a connection, and everything failed after 30 seconds.

Requires a running API on a throwaway database (scripts/test-live.sh).
"""
import time
from concurrent.futures import ThreadPoolExecutor

import httpx

BASE = "http://localhost:8000"


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=60, limits=httpx.Limits(max_connections=200)) as client:
        token = client.post(
            "/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"}
        ).json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        note = client.post("/api/notes", headers=headers, json={"title": "burst", "content": "x"}).json()

        def fetch(_: int) -> int:
            return client.get(f"/api/notes/{note['id']}", headers=headers).status_code

        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=150) as pool:
            codes = list(pool.map(fetch, range(600)))
        took = time.monotonic() - started
        assert set(codes) == {200}, {code: codes.count(code) for code in set(codes)}
        assert took < 25, f"burst took {took:.1f}s"
        client.delete(f"/api/notes/{note['id']}?permanent=true", headers=headers)
    print(f"PASS: 600 parallel note requests all answered ({took:.1f}s)")


if __name__ == "__main__":
    main()
