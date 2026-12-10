#!/usr/bin/env python3
"""Docs Impact check for pull requests into main.

The PR body must hold a line that starts with ``Docs Impact:`` followed by
either a link (http or https URL to a docs note, a docs draft or a landing PR)
or ``none`` plus a reason of at least MIN_REASON_WORDS words.

Text inside HTML comments is ignored, so the template's own hints never pass.

Usage: PR_BODY="..." python .github/scripts/check_docs_impact.py
Exit 0 when the body passes, 1 when it fails (the reason is printed).
"""

from __future__ import annotations

import os
import re
import sys

MIN_REASON_WORDS = 3

_COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
_LINE = re.compile(r"^\s*Docs Impact:(?P<value>.*)$", re.IGNORECASE | re.MULTILINE)
_LINK = re.compile(r"^<?https?://[^\s/<>]+\.[^\s<>]+", re.IGNORECASE)
_NONE = re.compile(r"^none\b(?P<reason>.*)$", re.IGNORECASE)
_WORD = re.compile(r"[^\W\d_]{2,}")

HELP = (
    "Add a line to the PR body, either\n"
    "  Docs Impact: https://<link to the docs note, docs draft or landing PR>\n"
    "or\n"
    f"  Docs Impact: none - <reason, at least {MIN_REASON_WORDS} words>"
)


def check(body: str | None) -> tuple[bool, str]:
    """Return (ok, message) for a PR body."""
    text = _COMMENT.sub("", body or "")
    lines = [m.group("value").strip() for m in _LINE.finditer(text)]
    if not lines:
        return False, "No line starting with 'Docs Impact:' in the PR body."

    problems = []
    for value in lines:
        if _LINK.match(value):
            return True, f"Docs Impact link: {value}"
        none = _NONE.match(value)
        if none:
            words = _WORD.findall(none.group("reason"))
            if len(words) >= MIN_REASON_WORDS:
                return True, f"Docs Impact none, reason: {none.group('reason').strip(' -:,;()')}"
            problems.append(
                f"'Docs Impact: {value}' says none but gives {len(words)} reason "
                f"word(s); at least {MIN_REASON_WORDS} are needed."
            )
            continue
        problems.append(f"'Docs Impact: {value}' is neither a link nor 'none' with a reason.")
    return False, " ".join(problems)


def main() -> int:
    ok, message = check(os.environ.get("PR_BODY"))
    if ok:
        print(f"PASS: {message}")
        return 0
    print(f"FAIL: {message}\n\n{HELP}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
