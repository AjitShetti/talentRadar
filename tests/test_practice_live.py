"""
tests/test_practice_live.py
~~~~~~~~~~~~~~~~~~~~~~~~~~~
The Live day scenario validator, ``domain/practice_live.py``: the Python twin of
``frontend/lib/live/scenario.ts``.

The two must answer alike, word for word, so neither is tested against a copy of the other's rules.
Both read ``frontend/e2e/live-scenario-cases.json`` (the TypeScript spec is
``frontend/e2e/live-scenario.rules.spec.ts``): a case there is a scenario and the exact first
problem found in it. A rule changed in one validator fails a case in the other's suite.
"""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

import pytest

from domain.practice_live import JS_WHITESPACE, LIVE_PART_KINDS, parse_live
from services.practice.design_catalogue import DESIGN_DIR

ROOT = Path(__file__).resolve().parents[1]
CASES_FILE = ROOT / "frontend" / "e2e" / "live-scenario-cases.json"
TYPES_FILE = ROOT / "frontend" / "lib" / "live" / "types.ts"

SHARED = json.loads(CASES_FILE.read_text(encoding="utf-8"))
BASE: dict[str, Any] = SHARED["base"]
CASES: list[dict[str, Any]] = SHARED["cases"]

#: The code points that JavaScript's ``String.prototype.trim()`` removes (checked in Node 22).
JS_TRIMMED = {
    0x0009, 0x000A, 0x000B, 0x000C, 0x000D, 0x0020, 0x00A0, 0x1680,
    0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
    0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF,
}  # fmt: skip


# ------------------------------------------------------------------------------- the shared cases


def _walk(node: Any, path: list[Any]) -> Any:
    for key in path:
        node = node[key]
    return node


def _apply(draft: Any, step: dict[str, Any]) -> None:
    if "set" in step:
        path = step["set"]
        _walk(draft, path[:-1])[path[-1]] = copy.deepcopy(step["to"])
    elif "delete" in step:
        path = step["delete"]
        del _walk(draft, path[:-1])[path[-1]]
    else:
        _walk(draft, step["append"]).append(copy.deepcopy(step["item"]))


def _raw_of(case: dict[str, Any]) -> Any:
    if "raw" in case:
        return copy.deepcopy(case["raw"])
    draft = copy.deepcopy(BASE)
    for step in case["mutations"]:
        _apply(draft, step)
    return draft


def test_the_shared_cases_are_well_formed() -> None:
    names = [case["name"] for case in CASES]
    assert len(names) > 150
    assert len(set(names)) == len(names)
    for case in CASES:
        assert isinstance(case["must_handle_count"], int), case["name"]
        assert ("raw" in case) != ("mutations" in case), case["name"]
        assert case["error"] is None or isinstance(case["error"], str), case["name"]
    # Both outcomes are covered, or a validator that refuses everything would pass.
    assert any(case["error"] is None for case in CASES)
    assert any(case["error"] is not None for case in CASES)


@pytest.mark.parametrize("case", CASES, ids=lambda case: str(case["name"]))
def test_the_shared_case_gets_the_same_answer_as_the_typescript_twin(case: dict[str, Any]) -> None:
    raw = _raw_of(case)
    if case["error"] is None:
        # A valid scenario comes back as it was written, with nothing added.
        assert parse_live(raw, case["must_handle_count"]) == raw
        return
    with pytest.raises(ValueError) as caught:
        parse_live(raw, case["must_handle_count"])
    assert str(caught.value) == case["error"]


# ------------------------------------------------------------------------------ what is accepted


def test_the_spec_example_validates_and_comes_back_unchanged() -> None:
    parsed = parse_live(BASE, 5)
    assert parsed == BASE
    assert parsed is not BASE
    assert parsed["flows"][0] is not BASE["flows"][0]
    assert "cache_warmup_s" not in parsed


def test_validation_does_not_touch_what_it_is_given() -> None:
    draft = copy.deepcopy(BASE)
    parse_live(draft, 5)
    with pytest.raises(ValueError):
        parse_live({**draft, "extra": 1}, 5)
    assert draft == BASE


def test_the_result_is_rebuilt_so_it_shares_nothing_with_the_input() -> None:
    draft = copy.deepcopy(BASE)
    parsed = parse_live(draft, 5)
    draft["flows"][0]["rate"][0][1] = 999999
    draft["window"][0] = "00:00"
    assert parsed == BASE


def test_the_result_is_plain_json() -> None:
    assert json.loads(json.dumps(parse_live(BASE, 5))) == BASE


def test_the_part_kinds_are_the_ones_the_frontend_knows() -> None:
    source = TYPES_FILE.read_text(encoding="utf-8")
    block = re.search(r"PART_KINDS = \[(.*?)\] as const", source, re.S)
    assert block is not None
    kinds = set(re.findall(r"'([a-z_]+)'", block.group(1)))
    assert kinds == LIVE_PART_KINDS
    assert len(LIVE_PART_KINDS) == 11


def test_whitespace_is_what_javascript_trims_and_not_what_python_strips() -> None:
    assert {ord(char) for char in JS_WHITESPACE} == JS_TRIMMED
    assert len(JS_WHITESPACE) == len(JS_TRIMMED)
    # The difference that makes str.strip() the wrong tool: both directions.
    assert chr(0xFEFF).strip() == chr(0xFEFF)
    assert chr(0x1C).strip() == ""
    assert chr(0x85).strip() == ""


# --------------------------------------------------- what only Python can be given (no JSON for it)


def test_a_number_that_is_not_a_number_is_refused_not_a_crash() -> None:
    for bad in (float("nan"), float("inf"), float("-inf")):
        draft = copy.deepcopy(BASE)
        draft["flows"][0]["rate"][1][1] = bad
        with pytest.raises(ValueError, match=r"^flows\[0\]\.rate\[1\]\[1\]: must be 0 to 1000000$"):
            parse_live(draft, 5)


def test_an_integer_too_large_for_a_float_is_refused_not_a_crash() -> None:
    for field in ("seed", "version"):
        draft = copy.deepcopy(BASE)
        draft[field] = 10**400
        with pytest.raises(ValueError, match=rf"^{field}: must be a whole number"):
            parse_live(draft, 5)
    draft = copy.deepcopy(BASE)
    draft["flows"][0]["rate"][1][1] = -(10**400)
    with pytest.raises(ValueError, match=r"must be 0 to 1000000$"):
        parse_live(draft, 5)


def test_a_problem_with_no_lines_refuses_nothing_when_no_check_points_at_one() -> None:
    draft = copy.deepcopy(BASE)
    for check in draft["checks"]:
        check.pop("must_handle", None)
    assert parse_live(draft, 0) == draft
    assert parse_live(draft, -3) == draft


# ----------------------------------------------------------------------- the scenarios that ship


def _shipped() -> list[dict[str, Any]]:
    return [
        json.loads(file.read_text(encoding="utf-8"))
        for file in sorted(Path(DESIGN_DIR).glob("*.json"))
    ]


def test_every_live_block_a_problem_file_carries_validates_and_is_unchanged() -> None:
    live = [problem for problem in _shipped() if "live" in problem]
    assert live, "no problem file carries a live block"
    for problem in live:
        assert parse_live(problem["live"], len(problem["must_handle"])) == problem["live"], problem[
            "slug"
        ]
