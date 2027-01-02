"""Attachments on disk: written and read in pieces, encrypted or not (api/app/services/vault.py)."""
import secrets
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402

from app.services import vault  # noqa: E402
from app.services.storage import open_stored, stored_size, write_stored  # noqa: E402


def main() -> None:
    key = secrets.token_bytes(32)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "file.bin"
        for size in (0, 1, 15, 16, 17, vault.PIECE, 2 * vault.PIECE + 5):
            data = secrets.token_bytes(size)
            for used in (None, key):
                write_stored(path, (data[at : at + 1000] for at in range(0, size, 1000)), used)
                stored = open_stored(path, used)
                assert (stored.size, stored_size(path, used)) == (size, size)
                assert b"".join(stored.read()) == data
                for start, end in ((0, 1), (1, 16), (15, 33), (16, 32), (size // 2, size), (size - 1, size)):
                    if 0 <= start < end <= size:
                        assert b"".join(stored.read(start, end)) == data[start:end], (size, start, end)

        # Files written in one go by an older version read the same, and the other way round.
        nonce = secrets.token_bytes(12)
        path.write_bytes(vault.FILE_MARK + nonce + AESGCM(key).encrypt(nonce, data, b""))
        assert b"".join(open_stored(path, key).read()) == data
        write_stored(path, data, key)
        raw = path.read_bytes()[len(vault.FILE_MARK) :]
        assert AESGCM(key).decrypt(raw[:12], raw[12:], b"") == data

        # A wrong key or a changed byte is noticed before anything is sent.
        changed = bytearray(path.read_bytes())
        changed[len(changed) // 2] ^= 1
        (Path(folder) / "changed").write_bytes(changed)
        for file, used in ((path, secrets.token_bytes(32)), (Path(folder) / "changed", key)):
            try:
                open_stored(file, used)
            except vault.VaultError:
                continue
            raise AssertionError("opened")

        # A write that stops half way leaves the old file.
        def stops():
            yield b"new"
            raise OSError

        try:
            write_stored(path, stops(), key)
        except OSError:
            pass
        assert b"".join(open_stored(path, key).read()) == data
        assert sorted(p.name for p in Path(folder).iterdir()) == ["changed", "file.bin"]
    print("PASS: attachments in pieces, encrypted and plain")


if __name__ == "__main__":
    main()
