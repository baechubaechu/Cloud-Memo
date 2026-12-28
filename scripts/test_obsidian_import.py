"""Live regression: importing an Obsidian vault (scripts/import_obsidian.py) end to end.

Builds a sample vault in a temp folder and runs the real importer against it: dry run, a
trial of a few notes, the full import, and re-runs after changes on either side. Checks
links, attachments, tags, folders, dates, counts, and that the vault itself is untouched.

Requires a running API. Run it against a throwaway database, not your notes.
"""
import hashlib
import io
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx
from PIL import Image

BASE = "http://localhost:8000"
HERE = Path(__file__).resolve().parent
MODIFIED = datetime(2024, 3, 5, 6, 7, 8, tzinfo=timezone.utc)


def png(color: str) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), color).save(buf, "PNG")
    return buf.getvalue()


def build_vault(root: Path) -> None:
    files = {
        "홈.md": (
            "---\ntags: [시작, 프로젝트/메모]\ncreated: 2023-01-02T03:04:05+09:00\nrelated: \"[[회의록]]\"\n---\n"
            "# 홈\n[[회의록]] 그리고 [[회의록#결정/보류|지난 회의]] 와 [[업무/계획]]\n"
            "아직 없는 [[미래 노트]] #할일 `#코드아님 [[회의록]]`\n"
            "![[그림.png]]\n"
            "글 중간 ![[그림.png|300]] 이미지\n"
            "- ![[녹음.m4a]]\n"
            "![[회의록]]\n"
            "```\n[[회의록]] #블록안\n```\n"
            "| 이름 | 링크 |\n|---|---|\n| 가 | [[회의록\\|표 링크]] |\n| 나 | ![[그림.png\\|50]] |\n끝\n"
            "[계획 보기](업무/계획.md) [누리집](https://example.com/a.png) [[#홈]]\n"
        ),
        "업무/회의록.md": "회의록 본문 [[홈]]\r\n![설명|120](첨부/공백%20있는%20그림.png)\r\n[자료](../첨부/자료.pdf)\n",
        "업무/계획.md": "---\ntags: 계획, 업무\n---\n[[없는그림.png]] ![[사라진.png]]\n[[개인/계획]]\n",
        "개인/계획.md": "개인 계획 [[계획]] #2024 #y2024",
        "개인/깊은/폴더/메모 100% [완].md": "대괄호 제목",
        unicodedata.normalize("NFD", "개인/맥에서 온 노트.md"): "[[홈]]",
        "빈 노트.md": "",
        "참조.md": "[[맥에서 온 노트]] [[메모 100% [완]]]",
        "날짜.md": "---\ncreated: 2022.7.9\nbad: [\n---\n속성이 깨진 노트",
        "큰파일.md": "![[big.bin]]",
    }
    binaries = {
        "첨부/그림.png": png("red"),
        "첨부/공백 있는 그림.png": png("blue"),
        "첨부/녹음.m4a": b"fake audio",
        "첨부/자료.pdf": b"%PDF-1.4 fake",
        "첨부/안 쓰는 파일.png": png("green"),
        "보드.canvas": b"{}",
        "첨부/big.bin": b"\0" * (26 * 1024 * 1024),
        ".obsidian/app.json": b"{}",
        ".trash/지운 노트.md": b"trash",
    }
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(text.encode("utf-8"))
    for rel, data in binaries.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(data)
    (root / "옛 인코딩.md").write_bytes("한글 윈도 인코딩".encode("cp949"))
    (root / "빈 폴더").mkdir()
    for path in root.rglob("*"):
        if path.is_file():
            os.utime(path, (MODIFIED.timestamp(), MODIFIED.timestamp()))


def snapshot(root: Path) -> dict:
    return {
        str(p.relative_to(root)): (p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).hexdigest())
        for p in root.rglob("*") if p.is_file()
    }


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp, httpx.Client(base_url=BASE, timeout=60) as client:
        r = client.post("/api/auth/login", data={"username": "local", "password": "1234", "grant_type": "password"})
        r.raise_for_status()
        client.headers["Authorization"] = f"Bearer {r.json()['access_token']}"

        vault = Path(tmp) / f"ZZOBS {uuid.uuid4().hex[:8]}"
        vault.mkdir()
        build_vault(vault)
        top = vault.name  # 앱의 다른 노트와 섞이지 않게 이 폴더 아래로 가져온다.
        # 같은 자리에 이미 있던 앱 노트 — 덮어쓰지 않고 다른 이름으로 들어와야 한다.
        top_id = client.post("/api/folders", json={"name": top}).json()["id"]
        own = client.post("/api/notes", json={"title": "빈 노트", "content": "내 노트", "folder_id": top_id}).json()

        def run(*args: str, code: int) -> str:
            before = snapshot(vault)
            done = subprocess.run(
                [sys.executable, str(HERE / "import_obsidian.py"), str(vault), "--into", top,
                 "--server", BASE, "--report-dir", str(Path(tmp) / "reports"), *args],
                env={**os.environ, "MEMO_PASSWORD": "1234", "PYTHONUTF8": "1"},
                capture_output=True, text=True, encoding="utf-8",
            )
            assert done.returncode == code, f"exit {done.returncode}\n{done.stdout}\n{done.stderr}"
            assert snapshot(vault) == before, "the vault must not change"
            return done.stdout

        def notes() -> dict[str, dict]:
            """폴더 경로/제목 → 목록 항목 (가져온 폴더 아래만)."""
            folders = {f["id"]: f for f in client.get("/api/folders").json()}

            def path(folder_id):
                parts = []
                while folder_id:
                    parts.insert(0, folders[folder_id]["name"])
                    folder_id = folders[folder_id]["parent_id"]
                return parts

            out = {}
            for n in client.get("/api/notes").json():
                parts = path(n["folder_id"])
                if parts[:1] == [top]:
                    out["/".join(parts[1:] + [n["title"]])] = n
            return out

        def detail(key: str) -> dict:
            return client.get(f"/api/notes/{notes()[key]['id']}").json()

        # ---- dry run / trial ----
        out = run("--dry-run", code=0)
        assert "새로 만들 노트   12개" in out, out  # 노트 11 + 첨부 모음
        assert len(notes()) == 1
        out = run("--limit", "3", code=0)
        assert "전체 11개 중 3개만" in out, out
        assert len(notes()) == 4, notes().keys()
        run("--limit", "3", code=0)
        assert len(notes()) == 4

        # ---- full import: 큰 파일 하나만 빠진다 ----
        out = run(code=1)
        assert "노트   원본 11개 / 앱 11개  일치" in out, out
        assert "첨부   원본 7개 / 앱 6개  1개 부족" in out, out
        assert "너무 큰 첨부: 1개" in out and "첨부/big.bin" in out, out
        assert "사라진.png" in out, out
        all_notes = notes()
        assert len(all_notes) == 13, all_notes.keys()
        assert detail("빈 노트")["content"] == "내 노트" and detail("빈 노트 2")["content"] == ""
        assert client.get(f"/api/notes/{own['id']}").json()["updated_at"] == own["updated_at"]

        home = detail("홈")
        p = f"/{top}"
        lines = home["content"].split("\n")
        assert lines[:5] == ["---", "tags: [시작, 프로젝트/메모]", "created: 2023-01-02T03:04:05+09:00",
                             f'related: "[[{p}/업무/회의록]]"', "---"], lines
        assert lines[6] == f"[[{p}/업무/회의록]] 그리고 [[{p}/업무/회의록#결정%2F보류|지난 회의]] 와 [[{p}/업무/계획]]", lines[6]
        assert lines[7] == "아직 없는 [[미래 노트]] #할일 `#코드아님 [[회의록]]`"
        by_name = {a["original_filename"]: a for a in home["attachments"]}
        assert set(by_name) == {"그림.png", "녹음.m4a"}, by_name
        pic, rec = by_name["그림.png"]["id"], by_name["녹음.m4a"]["id"]
        assert lines[8:12] == [f"![그림.png](attachment://{pic})", "글 중간 그림.png 이미지",
                               f"![그림.png|w=300](attachment://{pic})", f"![audio:녹음.m4a](attachment://{rec})"], lines
        assert lines[12:16] == [f"![[{p}/업무/회의록]]", "```", "[[회의록]] #블록안", "```"]
        assert lines[18:22] == [f"| 가 | [[{p}/업무/회의록\\|표 링크]] |", "| 나 | 그림.png |",
                                f"![그림.png|w=80](attachment://{pic})", "끝"], lines
        assert lines[22] == f"[[{p}/업무/계획|계획 보기]] [누리집](https://example.com/a.png) [[#홈]]"
        assert {t["name"] for t in home["tags"]} == {"시작", "프로젝트/메모", "할일"}
        assert datetime.fromisoformat(home["created_at"]) == datetime(2023, 1, 1, 18, 4, 5, tzinfo=timezone.utc)
        assert datetime.fromisoformat(home["updated_at"]) == MODIFIED, home["updated_at"]
        assert by_name["그림.png"]["has_thumbnail"] and by_name["녹음.m4a"]["kind"] == "audio"
        assert client.get(f"/api/attachments/{pic}/download").content == png("red")

        meeting = detail("업무/회의록")
        assert "\r" not in meeting["content"] and "|w=120](attachment://" in meeting["content"], meeting["content"]
        assert "[자료](attachment://" in meeting["content"]
        assert datetime.fromisoformat(meeting["created_at"]) == MODIFIED
        # 같은 이름이면 같은 폴더의 노트가 먼저다.
        assert f"[[{p}/개인/계획]]" in detail("개인/계획")["content"]
        assert {t["name"] for t in detail("개인/계획")["tags"]} == {"y2024"}
        assert {t["name"] for t in detail("업무/계획")["tags"]} == {"계획", "업무"}
        # 맥에서 온 풀어쓴 한글 이름도 링크가 이어진다.
        assert f"[[{p}/개인/맥에서 온 노트]]" in detail("참조")["content"]
        assert detail("큰파일")["content"] == "![[big.bin]]"
        assert detail("옛 인코딩")["content"] == "한글 윈도 인코딩"
        assert detail("날짜")["content"].startswith("---\ncreated: 2022.7.9")
        loose = detail("옵시디언 첨부 모음 (노트에 연결 안 됨)")
        assert {a["original_filename"] for a in loose["attachments"]} == {"안 쓰는 파일.png", "보드.canvas"}
        assert "빈 폴더" in {f["name"] for f in client.get("/api/folders").json()}
        assert "지운 노트" not in str(all_notes.keys())
        # 앱이 보기에도 링크가 이어져 있다.
        back = {b["note_title"] for b in client.get(f"/api/notes/{meeting['id']}/backlinks").json()}
        assert back == {"홈"}, back

        # ---- re-run changes nothing ----
        before = {k: (n["id"], n["change_seq"]) for k, n in notes().items()}
        out = run(code=1)
        assert "새 노트 0개, 갱신 0개" in out and "올린 첨부 0개" in out, out
        assert {k: (n["id"], n["change_seq"]) for k, n in notes().items()} == before

        # ---- both sides change ----
        (vault / "첨부/big.bin").unlink()
        (vault / "큰파일.md").write_text("작아짐", encoding="utf-8")
        (vault / "업무/회의록.md").write_text("원본에서 고침", encoding="utf-8")
        (vault / "첨부/그림.png").write_bytes(png("black"))
        (vault / "개인/깊은/폴더/메모 100% [완].md").rename(vault / "옮긴 메모.md")
        (vault / "빈 노트.md").write_text("원본 변경", encoding="utf-8")
        (vault / "새로 쓴 노트.md").write_text("[[옮긴 메모]]", encoding="utf-8")
        edited = client.patch(f"/api/notes/{before['빈 노트 2'][0]}", json={"content": "앱에서 고침"})
        assert edited.status_code == 200, edited.text
        tag = client.post("/api/tags", json={"name": f"{top} 앱 태그"}).json()
        client.post(f"/api/notes/{meeting['id']}/tags", json={"tag_ids": [tag["id"]]})
        client.delete(f"/api/notes/{before['날짜'][0]}")
        out = run(code=1)
        now = notes()
        assert detail("업무/회의록")["content"] == "원본에서 고침"
        assert now["업무/회의록"]["id"] == meeting["id"]
        assert [t["name"] for t in detail("업무/회의록")["tags"]] == [f"{top} 앱 태그"]
        versions = client.get(f"/api/notes/{meeting['id']}/versions").json()
        assert versions[0]["reason"] == "before_import" and versions[0]["content"] == meeting["content"]
        assert detail("빈 노트 2")["content"] == "앱에서 고침" and "앱에서도 고쳐서" in out, out
        assert "날짜" not in now and "휴지통에 있어 건너뛴 노트: 1개" in out, out
        moved_id = before["개인/깊은/폴더/메모 100% [완]"][0]
        assert now["개인/깊은/폴더/메모 100% [완]"]["id"] == moved_id and "옮긴 메모" not in now, now.keys()
        assert detail("새로 쓴 노트")["content"] == f"[[{p}/개인/깊은/폴더/메모 100%25 %5B완%5D]]"
        new_pic = re.search(r"!\[그림\.png\]\(attachment://([0-9a-f-]+)\)", detail("홈")["content"])[1]
        assert new_pic != pic and client.get(f"/api/attachments/{new_pic}/download").content == png("black")

        # ---- restore from trash; interrupted upload is picked up again ----
        client.delete(f"/api/attachments/{new_pic}")
        out = run("--restore-trashed", code=0)
        assert "노트   원본 12개 / 앱 12개  일치" in out and "올린 첨부 1개" in out, out
        assert notes()["날짜"]["id"] == before["날짜"][0]
        assert client.get(f"/api/attachments/{new_pic}/download").content == png("black")
        assert len(notes()) == 14, notes().keys()

        reports = sorted((Path(tmp) / "reports").glob("*.md"))
        assert reports and any("너무 큰 첨부" in r.read_text(encoding="utf-8") for r in reports)

        for n in notes().values():
            client.delete(f"/api/notes/{n['id']}", params={"permanent": "true"})
    print("PASS: obsidian import - links, attachments, tags, dates, counts, re-runs, untouched vault")


if __name__ == "__main__":
    main()
