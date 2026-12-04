#!/usr/bin/env bash
# Refresh the skills Alinery includes (alinery-app/src-tauri/vinculum-daemon/skills/) from their pinned upstream commits.
# Preserve the upstream licenses beside the copied skills.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/alinery-app/src-tauri/vinculum-daemon/skills"

ANTHROPIC_REPO=https://github.com/anthropics/skills
ANTHROPIC_PIN=ca45fc496a3436251f191354091d557da31c15b5
# doc-coauthoring is left out: upstream ships it without a LICENSE.txt, and the repository has no license of its own.
ANTHROPIC_SKILLS=(docx pdf pptx xlsx internal-comms)

OFFICE_REPO=https://github.com/claude-office-skills/skills
OFFICE_PIN=9c4c7d5cd2813a8936bf2c9fdb174ea883b85a11
OFFICE_SKILLS=(
  md-to-office office-to-md pdf-converter pdf-to-docx pdf-merge-split md-slides chart-designer data-analysis file-organizer
  table-extractor pdf-compress pdf-watermark pdf-ocr html-to-ppt ppt-visual batch-convert report-generator
  invoice-generator nda-generator contract-review meeting-notes proposal-writer
)
WORK="$(mktemp -d "${TMPDIR:-/tmp}/alinery-skills.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

fetch() { # repo pin dir
  git init -q "$3"
  git -C "$3" fetch -q --depth 1 "$1" "$2"
  git -C "$3" checkout -q FETCH_HEAD
}
fetch "$ANTHROPIC_REPO" "$ANTHROPIC_PIN" "$WORK/anthropic"
fetch "$OFFICE_REPO" "$OFFICE_PIN" "$WORK/office"

# Refresh upstream attribution and support files around Alinery's local PDF page-operation guide.
python3 "$ROOT/scripts/lib/normalize-included-skills.py" "$WORK/office" \
  "$WORK/anthropic/skills/pdf/forms.md" "$OUT/pdf-merge-split/SKILL.md" "${OFFICE_SKILLS[@]}"
for name in "${ANTHROPIC_SKILLS[@]}" "${OFFICE_SKILLS[@]}" doc-coauthoring; do rm -rf "${OUT:?}/$name"; done
mkdir -p "$OUT"
for name in "${ANTHROPIC_SKILLS[@]}"; do
  cp -R "$WORK/anthropic/skills/$name" "$OUT/$name"
  [ -f "$OUT/$name/LICENSE.txt" ] || { echo "ERROR: anthropics/skills $name has no LICENSE.txt" >&2; exit 1; }
done
for name in "${OFFICE_SKILLS[@]}"; do
  cp -R "$WORK/office/$name" "$OUT/$name"
done
cp "$WORK/office/LICENSE" "$OUT/LICENSE.claude-office-skills.txt"
find "$OUT" -name .DS_Store -delete
echo "skills ready: $OUT (anthropics/skills $ANTHROPIC_PIN, claude-office-skills/skills $OFFICE_PIN)"
