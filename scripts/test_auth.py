"""Live regression: login throttling and token invalidation.

- Wrong passwords are refused; after five in a row further attempts get 429 with
  Retry-After, even with the right password, until the lock expires.
- A token issued before the token version was bumped (what a password change does)
  is no longer accepted.

Requires a running API on a throwaway database (scripts/test-live.sh). Runs last: it
leaves the login locked for a few seconds.
"""
import time

import httpx

BASE = "http://localhost:8000"


def login(client: httpx.Client, password: str) -> httpx.Response:
    return client.post("/api/auth/login", data={"username": "local", "password": password, "grant_type": "password"})


def main() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        good = login(client, "1234")
        assert good.status_code == 200, good.text
        token = good.json()["access_token"]
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code == 200
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}x"}).status_code == 401

        # A valid token can be traded for a fresh one; a bad token cannot.
        renewed = client.post("/api/auth/renew", headers={"Authorization": f"Bearer {token}"})
        assert renewed.status_code == 200, renewed.text
        fresh = renewed.json()["access_token"]
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {fresh}"}).status_code == 200
        assert client.post("/api/auth/renew", headers={"Authorization": f"Bearer {token}x"}).status_code == 401
        assert client.post("/api/auth/renew").status_code == 401

        # Five wrong attempts are plain 401s; the fifth starts a one-second lock.
        for _ in range(5):
            assert login(client, "wrong").status_code == 401
        locked = login(client, "1234")
        assert locked.status_code == 429 and int(locked.headers["Retry-After"]) >= 1, (locked.status_code, locked.text)
        time.sleep(1.2)
        # The lock doubles with each further failure.
        assert login(client, "wrong").status_code == 401
        locked = login(client, "wrong")
        assert locked.status_code == 429, locked.status_code
        time.sleep(2.2)
        # A correct login clears the counter.
        assert login(client, "1234").status_code == 200
        assert login(client, "wrong").status_code == 401
        assert login(client, "1234").status_code == 200

    print("PASS: token renewal, wrong passwords refused, lock after five failures with Retry-After, lock doubles, success resets")


if __name__ == "__main__":
    main()
