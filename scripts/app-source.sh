# Sourced by build-apps.sh and check-apps.sh.
# app_source desktop|android: a fingerprint of the files an app is built from, as they are on disk.
app_source() {
  git ls-files -co --exclude-standard -- "$1" | grep -vE "^$1/test/|\.md$" | LC_ALL=C sort \
    | while read -r file; do if [ -f "$file" ]; then printf '%s %s\n' "$(git hash-object "$file")" "$file"; fi; done | sha256sum | cut -d' ' -f1
}
