"""옵시디언 볼트를 Cloud Memo 로 가져온다. 볼트의 파일은 읽기만 한다.

    python scripts/import_obsidian.py "C:\\경로\\볼트" --dry-run     무엇이 옮겨질지 보기만 (저장하지 않음)
    python scripts/import_obsidian.py "C:\\경로\\볼트" --limit 10    노트 10개로 시험
    python scripts/import_obsidian.py "C:\\경로\\볼트"               전체

다시 실행하면 새로 생기거나 바뀐 노트만 반영한다. 가져온 뒤 앱에서 고친 노트는 덮어쓰지 않는다.
윈도에서는 scripts/import-obsidian.ps1 로 실행하면 된다. 설명: docs/OBSIDIAN_IMPORT.md
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from collections import Counter
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from obsidian_vault import (
    Issue,
    VaultFile,
    attachment_id,
    attachment_marker,
    convert_note,
    pick_sample,
    scan_vault,
    sha256_text,
)

BATCH_NOTES = 50
BATCH_CHARS = 2_000_000
# 어느 노트에도 연결되지 않은 첨부를 모아 두는 노트. 파일 경로로는 나올 수 없는 이름을 쓴다.
LOOSE_PATH = "//loose-attachments"
LOOSE_TITLE = "옵시디언 첨부 모음 (노트에 연결 안 됨)"


class ApiFailure(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(f"{status} {detail}")
        self.status = status


class Api:
    def __init__(self, server: str):
        self.base = server.rstrip("/") + "/api"
        self.token = ""
        self.unlock_token = ""

    def call(self, method: str, path: str, *, params: dict | None = None, body: object = None,
             data: bytes | None = None, content_type: str = "application/json"):
        url = self.base + path + (f"?{urlencode(params)}" if params else "")
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": content_type}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if self.unlock_token:
            headers["X-Folder-Unlock"] = self.unlock_token
        # 모든 요청은 두 번 보내도 결과가 같아서, 끊기면 그대로 다시 보낸다.
        for attempt in range(4):
            try:
                request = urllib.request.Request(url, data=data, method=method, headers=headers)
                with urllib.request.urlopen(request, timeout=300) as response:
                    return json.loads(response.read())
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")[:300]
                if exc.code not in (502, 503, 504) or attempt == 3:
                    raise ApiFailure(exc.code, detail) from exc
            except (urllib.error.URLError, ConnectionError, TimeoutError) as exc:
                if attempt == 3:
                    raise ApiFailure(0, f"서버에 연결하지 못했습니다: {exc}") from exc
            time.sleep(2**attempt)

    def login(self, password: str) -> None:
        form = urlencode({"username": "local", "password": password, "grant_type": "password"}).encode()
        self.token = self.call("POST", "/auth/login", data=form, content_type="application/x-www-form-urlencoded")["access_token"]

    def open_locked_folders(self) -> None:
        """잠근 폴더가 있으면 그 안에 이미 가져온 노트도 알아봐야 해서 잠금 비밀번호를 묻는다."""
        if not self.call("GET", "/lock")["unlocked"]:
            password = os.environ.get("MEMO_LOCK_PASSWORD") or getpass.getpass("잠금 폴더 비밀번호: ")
            self.unlock_token = self.call("POST", "/lock/unlock", body={"password": password})["token"]


def say(text: str = "") -> None:
    print(text, flush=True)


def run(args: argparse.Namespace) -> int:
    if not os.path.isdir(args.vault):
        say(f"볼트 폴더를 찾을 수 없습니다: {args.vault}")
        return 2
    api = Api(args.server)
    host = urlsplit(args.server).hostname or ""
    if args.server.startswith("http://") and host not in ("localhost", "127.0.0.1", "::1"):
        say("주의: https 가 아닌 주소라 비밀번호와 노트가 암호화되지 않은 채 전송됩니다.")
    try:
        api.login(os.environ.get("MEMO_PASSWORD") or getpass.getpass("Cloud Memo 비밀번호: "))
        api.open_locked_folders()
    except ApiFailure as exc:
        say("비밀번호가 맞지 않습니다." if exc.status in (401, 403) else f"로그인하지 못했습니다: {exc}")
        return 2

    say(f"볼트를 읽는 중: {args.vault}")
    vault = scan_vault(args.vault)
    name = args.vault_name or vault.name
    base = [p for p in args.into.replace("\\", "/").split("/") if p.strip()]
    issues = list(vault.issues)
    say(f"  노트 {vault.note_file_count}개, 첨부 {len(vault.attachments)}개")
    if not vault.notes:
        say("노트(.md)가 없습니다. 볼트 폴더가 맞는지 확인해 주세요.")
        return 2

    linked = {a.rel for n in vault.notes for a in n.attachments}
    loose = [a for a in vault.attachments if a.rel not in linked]
    items = [
        {"path": n.rel, "folder": base + n.file.folder, "title": n.title, "text_sha": n.text_sha} for n in vault.notes
    ]
    if loose:
        items.append({"path": LOOSE_PATH, "folder": base, "title": LOOSE_TITLE, "text_sha": LOOSE_PATH})
    # 링크가 가리킬 경로를 정하려면 10개만 시험할 때도 전체 목록이 필요하다.
    planned = api.call("POST", "/import/obsidian/plan", body={"vault": name, "notes": items})
    plan = {p["path"]: p for p in planned["notes"]}
    link_paths = {path: p["link_path"] for path, p in plan.items()}
    limit_bytes = planned["max_upload_bytes"]
    unreadable: set[str] = set()

    def usable(item: VaultFile) -> bool:
        if item.size > limit_bytes or item.rel in unreadable:
            return False
        try:
            return bool(item.sha)
        except OSError as exc:
            unreadable.add(item.rel)
            issues.append(Issue("읽지 못한 파일", item.rel, str(exc)))
            return False

    selected = pick_sample(vault.notes, args.limit) if args.limit else vault.notes
    trial = len(selected) < len(vault.notes)

    # ---- 변환 ----
    payloads: list[dict] = []
    files_by_note: dict[str, dict[str, VaultFile]] = {}
    actions: Counter[str] = Counter()
    unresolved = embedded = 0
    expected_files: dict[str, VaultFile] = {}

    for note in selected:
        p = plan[note.rel]
        for a in note.attachments:
            expected_files[a.rel] = a
        note_id = p["note_id"] or str(uuid.uuid4())
        converted = convert_note(vault, note, note_id, link_paths, usable)
        issues += converted.issues
        unresolved += converted.unresolved_notes
        embedded += converted.embedded_notes
        files_by_note[note.rel] = converted.attachments
        payloads.append({
            "id": note_id,
            "path": note.rel,
            "previous_path": p["previous_path"],
            "folder": base + note.file.folder,
            "title": p["title"],
            "content": converted.content,
            "tags": note.tags,
            "created_at": note.created.isoformat(),
            "updated_at": note.updated.isoformat(),
            "text_sha": note.text_sha,
            "source_sha": note.source_sha(usable),
        })
        if p["status"] == "new" and p["title"] != note.title:
            issues.append(Issue("이름을 바꿔 가져온 노트", note.rel, f"같은 폴더에 같은 이름의 노트가 있어 '{p['title']}' (으)로"))

    if loose and not trial:
        p = plan[LOOSE_PATH]
        note_id = p["note_id"] or str(uuid.uuid4())
        for a in loose:
            expected_files[a.rel] = a
        kept = {attachment_id(note_id, a): a for a in loose if usable(a)}
        lines = ["옵시디언 볼트에 있었지만 어느 노트에도 들어 있지 않던 파일들입니다."]
        previous_folder = None
        for att_id, a in kept.items():
            folder = "/".join(a.folder) or "(맨 위 폴더)"
            if folder != previous_folder:
                lines += ["", f"## {folder}"]
                previous_folder = folder
            lines.append(attachment_marker(att_id, a, as_link=True))
        now = datetime.now().astimezone().isoformat()
        content = "\n".join(lines)
        files_by_note[LOOSE_PATH] = kept
        if kept:
            payloads.append({
                "id": note_id, "path": LOOSE_PATH, "previous_path": None, "folder": base, "title": p["title"],
                "content": content, "tags": [], "created_at": now, "updated_at": now, "text_sha": LOOSE_PATH,
                "source_sha": sha256_text("\n".join(f"{a.rel} {a.sha}" for a in kept.values())),
            })

    for a in expected_files.values():
        if a.size > limit_bytes:
            issues.append(Issue("너무 큰 첨부", a.rel, f"{a.size / 1048576:.1f}MB (한도 {limit_bytes // 1048576}MB)"))

    # ---- 저장 ----
    def needs_send(item: dict) -> bool:
        p = plan[item["path"]]
        if p["status"] == "new" or p["previous_path"]:
            return True
        if p["status"] == "trashed":
            return args.restore_trashed
        return p["source_sha"] != item["source_sha"]

    to_send = [i for i in payloads if needs_send(i)]
    sending = {i["path"] for i in to_send}
    actions["unchanged"] = sum(1 for i in payloads if i["path"] not in sending and plan[i["path"]]["status"] == "live")
    for item in payloads:
        if item["path"] not in sending and plan[item["path"]]["status"] == "trashed":
            issues.append(Issue("앱의 휴지통에 있어 건너뛴 노트", item["path"], "되살려 가져오려면 --restore-trashed"))
    for path in planned["gone"]:
        if path != LOOSE_PATH:
            issues.append(Issue("원본에서 없어진 노트", path, "앱의 노트는 그대로 두었습니다"))

    if args.dry_run:
        say()
        say("미리보기입니다. 아무것도 저장하지 않았습니다.")
        say(f"  새로 만들 노트   {sum(plan[i['path']]['status'] == 'new' for i in to_send)}개")
        say(f"  다시 반영할 노트 {sum(plan[i['path']]['status'] != 'new' for i in to_send)}개")
        say(f"  그대로인 노트    {actions['unchanged']}개")
        say(f"  첨부 파일        {len(expected_files)}개")
        write_report(args, name, [], issues, unresolved, embedded)
        return 0

    def upload(path: str, note_id: str, missing: list[str]) -> None:
        for att_id in missing:
            a = files_by_note.get(path, {}).get(att_id)
            if a is None:
                # 앱에서 고친 노트에 남은 예전 첨부 등 — 지금 볼트에는 그 내용이 없다.
                issues.append(Issue("올리지 못한 첨부", path, "본문이 가리키는 파일의 예전 내용이 볼트에 없습니다"))
                continue
            try:
                api.call("PUT", f"/import/obsidian/attachments/{att_id}", data=a.read(),
                         content_type="application/octet-stream",
                         params={"note_id": note_id, "vault": name, "path": a.rel, "name": a.name, "sha256": a.sha})
                actions["attachments"] += 1
            except OSError as exc:
                issues.append(Issue("올리지 못한 첨부", a.rel, str(exc)))
            except ApiFailure as exc:
                if exc.status in (0, 401):
                    raise
                detail = "가져오는 사이에 파일이 바뀌었습니다" if exc.status == 422 else str(exc)
                issues.append(Issue("올리지 못한 첨부", a.rel, detail))

    def send(batch: list[dict]) -> None:
        body = {"vault": name, "notes": batch, "restore_trashed": args.restore_trashed}
        try:
            results = api.call("POST", "/import/obsidian/notes", body=body)
        except ApiFailure as exc:
            if exc.status in (0, 401):
                raise
            if len(batch) == 1:
                issues.append(Issue("저장하지 못한 노트", batch[0]["path"], str(exc)))
                return
            # 묶음 중 하나가 문제면 하나씩 다시 보내 나머지는 살린다.
            for item in batch:
                send([item])
            return
        for r in results:
            actions[r["action"]] += 1
            if r["action"] == "kept_edited":
                issues.append(Issue("앱에서도 고쳐서 그대로 둔 노트", r["path"], "원본의 새 내용은 반영하지 않았습니다"))
            upload(r["path"], r["note_id"], r["missing_attachments"])

    if not trial:
        folders = [base + f for f in vault.empty_folders]
        if folders:
            api.call("POST", "/import/obsidian/notes", body={"vault": name, "folders": folders})
    batch: list[dict] = []
    done = 0
    for item in to_send:
        if batch and (len(batch) >= BATCH_NOTES or sum(len(i["content"]) for i in batch) + len(item["content"]) > BATCH_CHARS):
            send(batch)
            done += len(batch)
            say(f"  {done}/{len(to_send)}")
            batch = []
        batch.append(item)
    if batch:
        send(batch)
        say(f"  {len(to_send)}/{len(to_send)}")
    # 지난번에 첨부를 올리다 끊긴 노트.
    for item in payloads:
        p = plan[item["path"]]
        if item["path"] not in sending and p["status"] == "live" and p["missing_attachments"]:
            upload(item["path"], p["note_id"], p["missing_attachments"])

    # ---- 원본과 비교 ----
    status = api.call("GET", "/import/obsidian/status", params={"vault": name})
    in_app = set(status["notes"])
    ok_files = {a["path"] for a in status["attachments"] if a["ok"]}
    wanted_notes = {n.rel for n in selected}
    note_total = len(selected) if trial else vault.note_file_count
    missing_notes = sorted(wanted_notes - in_app)
    missing_files = sorted(set(expected_files) - ok_files)
    explained = {i.path for i in issues}
    for path in missing_notes + missing_files:
        if path not in explained:
            issues.append(Issue("앱에서 찾지 못한 항목", path, "다시 실행해 보세요"))
    note_ok = len(wanted_notes & in_app)
    file_ok = len(set(expected_files) & ok_files)
    summary = [
        f"노트   원본 {note_total}개 / 앱 {note_ok}개  {'일치' if note_total == note_ok else f'{note_total - note_ok}개 부족'}",
        f"첨부   원본 {len(expected_files)}개 / 앱 {file_ok}개  "
        + ("일치" if len(expected_files) == file_ok else f"{len(expected_files) - file_ok}개 부족"),
        f"이번 실행: 새 노트 {actions['created']}개, 갱신 {actions['updated']}개, 그대로 "
        f"{actions['unchanged'] + actions['kept_edited']}개, 올린 첨부 {actions['attachments']}개",
    ]
    if trial:
        summary.insert(0, f"시험 실행: 전체 {vault.note_file_count}개 중 {len(selected)}개만 가져왔습니다.")
    elif loose:
        summary.append(f"노트에 연결되지 않은 첨부 {len(loose)}개는 '{plan[LOOSE_PATH]['title']}' 노트에 모았습니다.")
    say()
    for line in summary:
        say(line)
    if trial:
        say()
        say("가져온 노트:")
        for n in selected:
            say(f"  - {n.rel}  ({', '.join(sorted(n.features)) or '글만'})")
    write_report(args, name, summary, issues, unresolved, embedded)
    return 0 if note_total == note_ok and len(expected_files) == file_ok else 1


def write_report(args: argparse.Namespace, name: str, summary: list[str], issues: list[Issue], unresolved: int, embedded: int) -> None:
    grouped: dict[str, list[Issue]] = {}
    for issue in {(i.kind, i.path, i.detail): i for i in issues}.values():
        grouped.setdefault(issue.kind, []).append(issue)
    notes = []
    if unresolved:
        notes.append(f"아직 만들지 않은 노트를 가리키는 링크 {unresolved}개는 원본 그대로 두었습니다.")
    if embedded:
        notes.append(f"다른 노트를 끼워 넣은 곳(![[노트]]) {embedded}개는 앱에서 링크로 보입니다.")
    out = [f"# 옵시디언 가져오기 결과 — {name}", "", datetime.now().strftime("%Y-%m-%d %H:%M"), ""]
    if args.dry_run:
        out += ["미리보기 (저장하지 않음)", ""]
    out += [f"- {line}" for line in summary + notes] + [""]
    say()
    if grouped:
        say("확인할 항목:")
    for kind, rows in grouped.items():
        say(f"  {kind}: {len(rows)}개")
        for row in rows[:5]:
            say(f"    - {row.path}" + (f" — {row.detail}" if row.detail else ""))
        if len(rows) > 5:
            say(f"    … 나머지 {len(rows) - 5}개는 결과 파일에")
        out += [f"## {kind} ({len(rows)}개)", ""]
        out += [f"- {r.path}" + (f" — {r.detail}" if r.detail else "") for r in rows] + [""]
    if not grouped:
        say("옮기지 못한 항목이 없습니다.")
        out.append("옮기지 못한 항목이 없습니다.")
    for line in notes:
        say(line)
    folder = Path(args.report_dir)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"obsidian-{datetime.now():%Y%m%d-%H%M%S}.md"
    path.write_text("\n".join(out) + "\n", encoding="utf-8")
    say(f"결과 파일: {path}")


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description="옵시디언 볼트를 Cloud Memo 로 가져옵니다 (원본은 읽기만 합니다).")
    parser.add_argument("vault", help="볼트 폴더")
    parser.add_argument("--server", default="http://localhost:8000", help="Cloud Memo 주소 (기본: %(default)s)")
    parser.add_argument("--dry-run", action="store_true", help="저장하지 않고 무엇이 옮겨질지만 보기")
    parser.add_argument("--limit", type=int, default=0, help="이 개수만 시험으로 가져오기")
    parser.add_argument("--into", default="", help="앱에서 이 폴더 아래에 넣기 (기본: 맨 위)")
    parser.add_argument("--restore-trashed", action="store_true", help="앱의 휴지통에 있는 가져온 노트를 되살리기")
    parser.add_argument("--vault-name", default="", help="볼트 이름 (기본: 폴더 이름). 폴더 이름을 바꿨을 때 예전 이름을 적는다")
    parser.add_argument("--report-dir", default=str(Path(__file__).resolve().parents[1] / "data" / "import-reports"))
    args = parser.parse_args()
    try:
        return run(args)
    except ApiFailure as exc:
        say(f"중단했습니다: {exc}")
        say("다시 실행하면 빠진 것부터 이어서 가져옵니다.")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
