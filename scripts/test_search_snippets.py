"""The search snippets the server returns follow the rules in fixtures/search_snippets.json (shared with the web app)."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from app.services.search_query import MAX_MATCHES, find_matches, like_pattern  # noqa: E402

for case in json.loads((ROOT / "scripts/fixtures/search_snippets.json").read_text(encoding="utf-8")):
    found, count = find_matches(case["content"], case["text"])
    assert ([list(item) for item in found], count) == (case["matches"], case["count"]), (case["name"], found, count)

(_, text), = find_matches("가" * 100 + "찾는말" + "나" * 200, "찾는말")[0]
assert text == "…" + "가" * 40 + "찾는말" + "나" * 117 + "…", text
found, count = find_matches("줄\n" * 50, "줄")
assert (len(found), count) == (MAX_MATCHES, 50)
assert like_pattern(r"50%_\a") == r"%50\%\_\\a%"
print("PASS: search snippets")
