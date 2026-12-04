"""Adapt the pinned Office skill metadata and PDF helper spelling to the Alinery runtime."""

import re
import sys
from pathlib import Path

# These six descriptions are the literal YAML string ">" in the upstream pin.
DESCRIPTIONS = {
    "md-to-office": "Convert Markdown to Word, PowerPoint, PDF and other Office formats with Pandoc",
    "office-to-md": "Convert Word, Excel, PowerPoint and PDF files to Markdown with markitdown",
    "md-slides": "Write a presentation in Markdown and export it to PDF, PPTX or HTML with Marp",
    "table-extractor": "Extract tables from PDF documents, including merged cells, borderless and multi-page tables, with camelot",
    "nda-generator": "Draft one-way or mutual non-disclosure agreements for investors, contractors and partnerships",
    "meeting-notes": "Turn raw meeting notes or transcripts into structured notes with decisions and action items",
}


def skill_parts(path):
    source = path.read_bytes()
    header, boundary, body = source.partition(b"\n---\n")
    if not boundary or not header.startswith(b"---\n"):
        raise ValueError(f"{path}: expected YAML frontmatter")
    return header, body


def normalize_office_skill(path, adapted_guide):
    header, body = skill_parts(path)
    # Preserve the original quoting and any indented continuation lines consumed by the catalog.
    fields = dict(re.findall(rb"^([\w-]+):([^\n]*(?:\n[ \t]+[^\n]*)*)", header, re.M))
    name = path.parent.name
    fields[b"name"] = b" " + name.encode()
    if fields[b"description"].strip() == b'">"':
        fields[b"description"] = f' "{DESCRIPTIONS[name]}"'.encode()
    keys = [b"name", b"description", b"version", b"author", b"license"]
    if b"disable-model-invocation" in fields:
        keys.append(b"disable-model-invocation")
    header = b"\n".join([b"---", *(key + b":" + fields[key] for key in keys)])
    if name == adapted_guide.parent.name:
        _, body = skill_parts(adapted_guide)
    path.write_bytes(header + b"\n---\n" + body)


if __name__ == "__main__":
    office, form_guide, adapted_guide = map(Path, sys.argv[1:4])
    for name in sys.argv[4:]:
        normalize_office_skill(office / name / "SKILL.md", adapted_guide)
    form_guide.write_bytes(form_guide.read_bytes().replace(
        b"python scripts/check_fillable_fields ", b"python scripts/check_fillable_fields.py "
    ))
