"""Tests for the Docs Impact PR body check (.github/scripts/check_docs_impact.py)."""

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github" / "scripts" / "check_docs_impact.py"
TEMPLATE = ROOT / ".github" / "PULL_REQUEST_TEMPLATE.md"

_spec = importlib.util.spec_from_file_location("check_docs_impact", SCRIPT)
check_docs_impact = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_docs_impact)
check = check_docs_impact.check


@pytest.mark.parametrize(
    "body",
    [
        None,
        "",
        "## What and why\n\nFixes a bug.",
        "Docs impact none, internal refactor only",  # no colon
        "See Docs Impact: none - internal refactor only",  # not at line start
        "<!-- Docs Impact: none - internal refactor only -->",  # inside a comment
        "<!--\nDocs Impact: https://github.com/Desearch-ai/desearch-landing/pull/1\n-->",
    ],
)
def test_missing_line_fails(body):
    ok, message = check(body)
    assert not ok
    assert "No line starting with 'Docs Impact:'" in message


@pytest.mark.parametrize(
    "value",
    ["none", "none.", "none -", "none - n/a", "None: refactor", "none - tests only", "NONE (1 2 3 4)"],
)
def test_none_without_reason_fails(value):
    ok, message = check(f"## Docs Impact\n\nDocs Impact: {value}\n")
    assert not ok
    assert "reason word(s)" in message


@pytest.mark.parametrize(
    "value",
    [
        "none - internal refactor only",
        "None: tests and CI config, no customer change",
        "NONE (dependency bump, same behaviour)",
        "none, logging change only",
    ],
)
def test_none_with_reason_passes(value):
    ok, message = check(f"Docs Impact: {value}")
    assert ok, message
    assert message.startswith("Docs Impact none")


@pytest.mark.parametrize(
    "value",
    [
        "https://github.com/Desearch-ai/desearch-landing/pull/530",
        "http://cosmic-lab.tail3dfeb4.ts.net:5174/docs/note.md",
        "<https://desearch.ai/docs/api-reference>",
        "https://docs.google.com/document/d/abc - docs draft for the new field",
    ],
)
def test_link_passes(value):
    ok, message = check(f"## What and why\n\nx\n\n  Docs Impact: {value}\n")
    assert ok, message
    assert message.startswith("Docs Impact link")


@pytest.mark.parametrize(
    "value",
    ["", "TBD", "<link, or none - reason>", "https://", "https://localhost", "ftp://x.example/doc", "later"],
)
def test_other_values_fail(value):
    ok, message = check(f"Docs Impact: {value}")
    assert not ok
    assert "neither a link nor 'none'" in message


def test_case_insensitive_key_and_crlf():
    ok, _ = check("x\r\ndocs impact: none - internal refactor only\r\n")
    assert ok


def test_any_valid_line_passes():
    body = "Docs Impact: TBD\nDocs Impact: none - internal refactor only"
    assert check(body)[0]


def test_unfilled_template_fails():
    ok, message = check(TEMPLATE.read_text())
    assert not ok
    assert "<link, or none - reason>" in message


@pytest.mark.parametrize(
    "replacement",
    [
        "Docs Impact: none - internal refactor only",
        "Docs Impact: https://github.com/Desearch-ai/desearch-landing/pull/530",
    ],
)
def test_filled_template_passes(replacement):
    body = TEMPLATE.read_text().replace("Docs Impact: <link, or none - reason>", replacement)
    assert check(body)[0]


@pytest.mark.parametrize(
    "body,code",
    [("Docs Impact: none - internal refactor only", 0), ("no line here", 1), ("Docs Impact: none", 1)],
)
def test_cli_exit_code(body, code):
    result = subprocess.run(
        [sys.executable, str(SCRIPT)],
        env={"PR_BODY": body, "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
    )
    assert result.returncode == code, result.stdout + result.stderr
    assert ("PASS:" if code == 0 else "FAIL:") in result.stdout
