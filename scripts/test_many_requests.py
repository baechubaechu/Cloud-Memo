"""Live regression: a burst of parallel requests must not starve the database pool.

The web app once asked for every note at the same moment. Requests holding a connection
waited for a worker thread while requests holding a thread waited for a connection, and
everything failed after 30 seconds. Closing the app did not help: the server kept working
through the abandoned requests, so the note list was still missing after reopening it.

Requires a running API on a throwaway database (scripts/test-live.sh).
"""
import asyncio
import time

import httpx

BASE = "http://localhost:8000"
BURST = 600


async def main() -> None:
    burst_limits = httpx.Limits(max_connections=BURST)
    async with httpx.AsyncClient(base_url=BASE, timeout=60) as client:
        login = await client.post(
            "/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"}
        )
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
        note = (await client.post("/api/notes", headers=headers, json={"title": "burst", "content": "x"})).json()
        path = f"/api/notes/{note['id']}"

        started = time.monotonic()
        async with httpx.AsyncClient(base_url=BASE, timeout=60, limits=burst_limits) as app:
            codes = [r.status_code for r in await asyncio.gather(*(app.get(path, headers=headers) for _ in range(BURST)))]
        took = time.monotonic() - started
        assert set(codes) == {200}, {code: codes.count(code) for code in set(codes)}
        assert took < 25, f"burst took {took:.1f}s"

        # The app is closed in the middle of a burst and opened again.
        async with httpx.AsyncClient(base_url=BASE, timeout=60, limits=burst_limits) as app:
            pending = [asyncio.create_task(app.get(path, headers=headers)) for _ in range(BURST)]
            await asyncio.sleep(0.5)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
        started = time.monotonic()
        listed = await client.get("/api/notes?archived=false", headers=headers)
        reopened = time.monotonic() - started
        assert listed.status_code == 200, listed.status_code
        assert reopened < 25, f"list after reopening took {reopened:.1f}s"

        await client.delete(f"{path}?permanent=true", headers=headers)
    print(f"PASS: {BURST} parallel note requests answered ({took:.1f}s); list after an abandoned burst ({reopened:.1f}s)")


if __name__ == "__main__":
    asyncio.run(main())
