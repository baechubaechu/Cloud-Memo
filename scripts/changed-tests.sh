#!/usr/bin/env bash
# Which CI jobs do these changed files need? Reads file names from stdin, one per line, and prints
# web=, api= and editor= (true or false). A file this list does not know runs everything.
# Everything runs before a deploy anyway (docs/RELEASE.md).
set -euo pipefail
web=false; api=false; editor=false
while IFS= read -r file; do
  case "$file" in
    "") ;;
    # Checked by the "apps" job, the Windows and phone tests, or not by any test.
    *.md|*.ps1|docs/*|desktop/*|mac/*|android/*|deploy/*|caddy/*|web/public/apps/*|LICENSE|.gitignore) ;;
    scripts/build-apps.sh|scripts/app-source.sh|scripts/check-apps.sh|scripts/deploy-vps.sh|scripts/make_icons.cjs) ;;
    .github/workflows/release.yml|.github/workflows/desktop.yml|.github/workflows/mac.yml|.github/workflows/mac-publish.yml|.github/workflows/android.yml) ;;
    scripts/test_editor_browser.cjs|scripts/test_sidebar_select.cjs|scripts/test_graph_browser.cjs|scripts/test_swipe_browser.cjs|scripts/test_accounts_browser.cjs|scripts/test_transcribe_browser.cjs) editor=true ;;
    scripts/fixtures/editor_layout.json|scripts/fixtures/korean_speech.webm) editor=true ;;
    scripts/test_*.cjs) web=true ;;
    web/*) web=true; editor=true ;;
    api/*|scripts/*.py) api=true ;;
    *) web=true; api=true; editor=true ;;
  esac
done
printf 'web=%s\napi=%s\neditor=%s\n' "$web" "$api" "$editor"
