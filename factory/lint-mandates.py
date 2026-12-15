#!/usr/bin/env python3
"""Validate Dark Factory seat mandates for exact headings, genericity, and secret hygiene."""

from __future__ import annotations

import re
import sys
from pathlib import Path

REQUIRED_FIELDS = ("Harness", "Model")

REQUIRED_HEADINGS = [
    "## Owns",
    "## Picks up work",
    "## Passes work on",
    "## Says no when",
]

MANDATE_FILES = [
    "mandates/lead.md",
    "mandates/builder.md",
    "mandates/verify.md",
]

# Patterns that should never appear in generic mandates (task-specific leakage).
TASK_LEAK_PATTERNS = [
    (r"(?i)\b(GET|POST|PUT|PATCH|DELETE)\s+/[a-z0-9_/{}-]+", "HTTP method + path"),
    (r"(?i)/api/v?\d*/[a-z0-9_/-]+", "API endpoint path"),
    (r"\b(400|401|403|404|409|422|500|502|503)\b", "HTTP status code"),
    (r"(?i)\b(fastapi|flask|django|express|nextjs|next\.js|react|postgres|postgresql|sqlite|redis|mongodb)\b", "framework/database name"),
]

# Secret-like patterns across tracked repository files.
SECRET_PATTERNS = [
    (r"sk-[A-Za-z0-9]{20,}", "API key prefix sk-..."),
    (r"ghp_[A-Za-z0-9]{20,}", "GitHub PAT"),
    (r"github_pat_[A-Za-z0-9_]{20,}", "GitHub fine-grained PAT"),
    (r"AIza[0-9A-Za-z\-_]{30,}", "Google API key"),
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "private key block"),
]

SKIP_DIRS = {".git", "node_modules", ".venv", "dist", "build"}


def check_mandate(path: Path) -> list[str]:
    errors: list[str] = []
    if not path.is_file():
        return [f"Missing mandate file: {path}"]

    text = path.read_text(encoding="utf-8")
    for field in REQUIRED_FIELDS:
        if not re.search(rf"(?im)^[-*_ \t]*{field}[*_ \t]*:[*_ \t]*[^*_\s]", text):
            errors.append(f"{path}: missing required `{field}:` line")

    headings = [line.strip() for line in text.splitlines() if line.startswith("## ")]

    if headings != REQUIRED_HEADINGS:
        errors.append(
            f"{path}: headings mismatch.\n  expected: {REQUIRED_HEADINGS}\n  found:    {headings}"
        )

    for pattern, label in TASK_LEAK_PATTERNS:
        for match in re.finditer(pattern, text):
            errors.append(f"{path}: potential task-specific {label}: {match.group(0)!r}")

    return errors


def check_secrets(root: Path) -> list[str]:
    errors: list[str] = []
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        for pattern, label in SECRET_PATTERNS:
            if re.search(pattern, text):
                errors.append(f"{path.relative_to(root)}: potential secret ({label})")

    return errors


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    errors: list[str] = []

    for rel in MANDATE_FILES:
        errors.extend(check_mandate(root / rel))

    errors.extend(check_secrets(root))

    if errors:
        print("FAIL: mandate/hygiene check failed:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        f"PASS: verified {len(MANDATE_FILES)} mandates "
        f"({', '.join(REQUIRED_HEADINGS)}) and secret hygiene."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
