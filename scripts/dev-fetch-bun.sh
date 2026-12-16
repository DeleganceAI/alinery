#!/usr/bin/env bash
# Fetch Bun at or above scripts/bun-pin.txt (exactly it for --release), install the pinned pi-durable 1.4.0
# packages, and compile alinery-vinculum-daemon beside the app executable for one cargo
# profile. `npm run tauri dev` and `npm run tauri build` run this with
# --no-download; run it bare to allow the Bun download.
# copy-sidecar.sh invokes this and places the binary as the Tauri sidecar.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PIN_FILE="$ROOT/scripts/bun-pin.txt"
PIN="$(tr -d '[:space:]' < "$PIN_FILE")"
PKG="$ROOT/alinery-app/src-tauri/vinculum-daemon"
TARGET="$(cargo metadata --format-version 1 --no-deps --manifest-path "$ROOT/alinery-app/src-tauri/Cargo.toml" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).target_directory')"
INSTALL="${TMPDIR:-/tmp}/alinery-bun-$PIN"

PROFILE=debug
CHECK=0
FORCE=0
DOWNLOAD=1
for arg in "$@"; do
  case "$arg" in
    --check) CHECK=1 ;;
    --release) PROFILE=release ;;
    --force) FORCE=1 ;;
    --no-download) DOWNLOAD=0 ;;
    *) echo "unknown option: $arg (want --check, --release, --force, --no-download)" >&2; exit 2 ;;
  esac
done
# Windows binaries carry `.exe`; `uname -s` is `Windows_NT` under Git Bash and `MINGW*`/`MSYS*`
# under the other Windows shells, so all of them count.
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT) EXE=".exe" ;;
  *) EXE="" ;;
esac
DEST="$TARGET/$PROFILE/alinery-vinculum-daemon$EXE"

version_ok() {
  local got="$1" need="$2"
  node -e 'const [a,b]=process.argv.slice(1).map(v=>v.split(".").map(Number)); const n=Math.max(a.length,b.length); for (let i=0;i<n;i++){const d=(a[i]??0)-(b[i]??0); if (d) process.exit(d>=0?0:1)}' "$got" "$need"
}

if [ "$CHECK" = 1 ]; then
  echo "pin: $PIN"
  if command -v bun >/dev/null 2>&1; then
    echo "bun: $(bun --version)"
  else
    echo "bun: MISSING"
  fi
  exit 0
fi

# bun install is a registry round trip and the compile rewrites a 70 MB binary, so
# an up-to-date output short-circuits both.
if [ "$FORCE" = 0 ] && [ -f "$DEST" ]; then
  # Recursive: most of the daemon is under src/domain, src/rpc and src/sync, and it bundles playbook-engine.
  # The app's package.json too: the daemon embeds its version (main.ts), and a release must not ship the last one's.
  if [ -z "$(find "$PIN_FILE" "$PKG/package.json" "$PKG/bun.lock" "$PKG/patches" "$ROOT/alinery-app/package.json" "$ROOT/alinery-app/shared" "$PKG/src" "$ROOT/playbook-engine/src" "$ROOT/proto/gen" -type f -newer "$DEST" -print -quit)" ]; then
    echo "alinery-vinculum-daemon: $DEST (up to date)"
    exit 0
  fi
fi

BUN="${BUN:-}"
if [ -z "$BUN" ]; then
  # The local install, then PATH: Windows' shim is `bun.exe` beside `bun`.
  for candidate in "$INSTALL/bin/bun" "$INSTALL/bin/bun.exe" "$(command -v bun 2>/dev/null || true)" "$(command -v bun.exe 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ] && version_ok "$("$candidate" --version 2>/dev/null)" "$PIN"; then
      BUN="$candidate"
      break
    fi
  done
fi
if [ -z "$BUN" ]; then
  if [ "$DOWNLOAD" = 0 ]; then
    # A release without Bun would bundle whatever daemon target/release last held.
    [ "$PROFILE" = release ] && { echo "ERROR: Bun $PIN is not installed, so the release daemon cannot be compiled (run scripts/dev-fetch-bun.sh)" >&2; exit 1; }
    echo "alinery-vinculum-daemon: skipped (Bun $PIN is not installed; run scripts/dev-fetch-bun.sh to fetch it)"
    exit 0
  fi
  mkdir -p "$INSTALL"
  curl -fsSL https://bun.sh/install | BUN_INSTALL="$INSTALL" bash -s "bun-v$PIN"
  BUN="$INSTALL/bin/bun"
fi
GOT="$("$BUN" --version)"
version_ok "$GOT" "$PIN" || { echo "ERROR: Bun $GOT is older than $PIN" >&2; exit 1; }
# A release is built by exactly the pinned Bun from exactly the lockfile; a dev build takes a newer Bun and may refresh the lock.
if [ "$PROFILE" = release ]; then
  [ "$GOT" = "$PIN" ] || { echo "ERROR: a release daemon needs Bun $PIN exactly, not $GOT" >&2; exit 1; }
fi

"$ROOT/scripts/install-proto.sh"
# Windows: bun cannot link the two `file:` dependencies without Developer Mode (EPERM), so it exits
# non-zero having installed everything else; the junction step below supplies those two.
if [ -n "$EXE" ]; then
  (cd "$PKG" && "$BUN" install --frozen-lockfile) || (cd "$PKG" && "$BUN" install) || true
elif [ "$PROFILE" = release ]; then
  (cd "$PKG" && "$BUN" install --frozen-lockfile)
else
  (cd "$PKG" && "$BUN" install --frozen-lockfile || "$BUN" install)
fi
# bun links the two `file:` dependencies with a symlink, which Windows refuses without Developer Mode
# (EPERM) and then leaves an empty directory behind, so the daemon cannot resolve `alinery-proto` or
# `playbook-engine`. A junction needs no privilege, so they are re-pointed at their real directories.
if [ -n "$EXE" ]; then
  node -e '
const { existsSync, rmSync, symlinkSync } = require("node:fs");
const pkg = process.argv[1];
for (const name of ["alinery-proto", "playbook-engine"]) {
  const link = `${pkg}/node_modules/${name}`;
  if (existsSync(`${link}/package.json`)) continue;
  rmSync(link, { recursive: true, force: true });
  symlinkSync(`${pkg}/../${name}`, link, "junction");
}
' "$PKG"
fi
# x64 Linux: the baseline build, which runs without AVX2 (older CPUs and many VMs); the remote x64 runtime uses it too.
COMPILE_TARGET=()
[ "$(uname -s)-$(uname -m)" = Linux-x86_64 ] && COMPILE_TARGET=(--target=bun-linux-x64-baseline)
# Compile beside the output and rename over it: a daemon still running the old build keeps its own file, where a write
# in place would change the pages under it (macOS kills a signed executable whose pages change). Run it in the package,
# because bun writes its `.bun-build` scratch into the working directory — from the app root that is a file vite
# watches, and the watch dies with EBUSY on Windows as the scratch is renamed away.
(
  cd "$PKG"
  "$BUN" build "$PKG/src/main.ts" "$PKG/src/platform/fsync-worker.ts" --compile ${COMPILE_TARGET[@]+"${COMPILE_TARGET[@]}"} --outfile "$DEST.tmp"
)
# bun appends `.exe` to a Windows outfile that does not already end in it.
chmod +x "$DEST.tmp$EXE"
mv -f "$DEST.tmp$EXE" "$DEST"
BYTES="$(wc -c < "$DEST" | tr -d ' ')"
START="$(node -e '
const { spawnSync } = require("node:child_process");
const start = process.hrtime.bigint();
const run = spawnSync(process.argv[1], ["--protocol-version"], { stdio: "ignore" });
if (run.status !== 0) process.exit(run.status ?? 1);
console.log((Number(process.hrtime.bigint() - start) / 1e9).toFixed(3));
' "$DEST")"
echo "alinery-vinculum-daemon: $DEST"
echo "size_bytes: $BYTES"
echo "cold_start_seconds: $START"
echo "compiler: $GOT"
