# Compile alinery-vinculum-daemon and place it as the Tauri sidecar `alinery-vinculum-daemon-<triple>`.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # src-tauri
ROOT="$(cd "$DIR/../.." && pwd)"
PROFILE="${1:-release}"
TRIPLE="$(rustc -vV | sed -n 's/host: //p')"
TARGET="$(cargo metadata --format-version 1 --no-deps --manifest-path "$DIR/Cargo.toml" |
  node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).target_directory')"
[ -n "$TARGET" ] || { echo "ERROR: could not resolve cargo target directory" >&2; exit 1; }
if [ "$PROFILE" = "release" ]; then
  bash "$ROOT/scripts/dev-fetch-bun.sh" --release --no-download
  BUILT="$TARGET/release"
else
  bash "$ROOT/scripts/dev-fetch-bun.sh" --no-download
  BUILT="$TARGET/debug"
fi
# Windows builds carry `.exe`, in the compiled name and in the sidecar's (`externalBin` gets the
# triple and, on Windows, the suffix).
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT) EXE=".exe" ;;
  *) EXE="" ;;
esac
DAEMON="$BUILT/alinery-vinculum-daemon$EXE"
[ -f "$DAEMON" ] || { echo "ERROR: $DAEMON was not compiled" >&2; exit 1; }
SIDE="$DIR/alinery-vinculum-daemon-$TRIPLE$EXE"
# Identical bytes still bump mtime, and these paths sit in the Tauri dev watch.
copy_if_changed() {
  if [ -f "$2" ] && cmp -s "$1" "$2"; then
    return
  fi
  cp "$1" "$2"
}
copy_if_changed "$DAEMON" "$SIDE"
# tauri-build fails on a missing bundle resource, so dev builds get an empty remote-runtime
# set; scripts/build-remote-runtimes.sh fills it for release.
mkdir -p "$DIR/resources/remote"
[ -f "$DIR/resources/remote/manifest.json" ] || printf '{"version":1,"glibc_floor":"","targets":{}}\n' > "$DIR/resources/remote/manifest.json"
chmod +x "$SIDE"
echo "sidecar ready: $SIDE"
