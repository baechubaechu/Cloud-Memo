"""The search snippets the server returns follow the rules in fixtures/search_snippets.json (shared with the web app)."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from app.services.search_query import MAX_MATCHES, find_matches, note_matches  # noqa: E402

for case in json.loads((ROOT / "scripts/fixtures/search_snippets.json").read_text(encoding="utf-8")):
    found, count = find_matches(case["content"], case["text"])
    assert ([list(item) for item in found], count) == (case["matches"], case["count"]), (case["name"], found, count)

(_, text), = find_matches("가" * 100 + "찾는말" + "나" * 200, "찾는말")[0]
assert text == "…" + "가" * 40 + "찾는말" + "나" * 117 + "…", text
found, count = find_matches("줄\n" * 50, "줄")
assert (len(found), count) == (MAX_MATCHES, 50)


def named(**fields):
    return SimpleNamespace(deleted_at=None, **fields)


note = SimpleNamespace(title="Budget", content="50%_\\a", tags=[named(name="일기장")], attachments=[named(original_filename="Photo.PNG")])
for tags, text, expected in (
    ([], "budget", True), ([], "50%_\\A", True), ([], "5_%", False), ([], "photo.png", True), ([], "일기", True),
    (["일기"], "", True), (["일기", "공부"], "", False), (["일기"], "none", False),
):
    assert note_matches(note, tags, text) is expected, (tags, text)
print("PASS: search snippets")
