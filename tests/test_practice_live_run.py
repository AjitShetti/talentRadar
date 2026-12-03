"""
tests/test_practice_live_run.py
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
Storing a Live day run on the design answer (spec 9.1 and 9.2): migration ``027_practice_live_run``,
the Python copies of the page's part rules in ``domain/practice_live.py`` (``clamp_knobs``,
``read_parts``, ``parts_hash``), the checks of a posted summary (``parse_run``), and
``design.record_run`` with its route.

``clamp_knobs`` and ``read_parts`` copy ``frontend/lib/live/parts.ts`` and ``design.ts``. Both are
tested here against ``frontend/e2e/live-design-cases.json``, which the TypeScript spec
``live-design-cases.rules.spec.ts`` reads too, so a rule changed in one language fails the other's
suite. The service tests run on SQLite in a temporary file; none of this needs PostgreSQL.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import math
import re
from collections.abc import AsyncIterator, Callable
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import JSON, event, select
from sqlalchemy.dialects.postgresql.base import PGDialect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from domain.practice_design import DesignProblem
from domain.practice_live import (
    ABSENT,
    ENGINE_VERSIONS,
    KNOBS,
    LIVE_PART_KINDS,
    StoredRunError,
    clamp_knobs,
    has_a_design,
    live_run_view,
    parse_run,
    parts_hash,
    read_parts,
    run_view,
)
from services.cache_backend import CacheBackend
from services.practice import daily, design
from services.practice.errors import PracticeConflict, PracticeInvalid, PracticeNotFound
from storage.database import Base
from storage.models import PracticeDay, PracticeDesignAnswer
from tests.test_practice_daily import Db, _token, add_user
from tests.test_practice_design_service import (
    AFTER_SIX,
    QUESTION,
    TUESDAY,
    TUESDAY_DAY,
    a_live_problem,
    add_answer,
    answers_of,
    days_of,
    problem,
)

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "storage" / "migrations" / "versions"
MIGRATION = VERSIONS / "027_practice_live_run.py"
CASES = json.loads((ROOT / "frontend" / "e2e" / "live-design-cases.json").read_text("utf-8"))

# ------------------------------------------------------------------------------------ builders


def part(
    element_id: str,
    kind: str,
    label: str | None = None,
    knobs: Any = ABSENT,
    **stated: Any,
) -> list[dict[str, Any]]:
    """A part as the page draws it: a rectangle that carries ``customData.tr``, and its label."""
    tr: dict[str, Any] = {"v": 1, "kind": kind, **stated}
    if knobs is not ABSENT:
        tr["knobs"] = knobs
    shape = {"id": element_id, "type": "rectangle", "customData": {"tr": tr}}
    if label is None:
        return [shape]
    return [
        shape,
        {"id": f"{element_id}-t", "type": "text", "text": label, "containerId": element_id},
    ]


def arrow(element_id: str, start: str, end: str) -> dict[str, Any]:
    return {
        "id": element_id,
        "type": "arrow",
        "startBinding": {"elementId": start},
        "endBinding": {"elementId": end},
    }


def drawing(db_knobs: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Users to a service to a database: three labelled shapes, so feedback could read it too."""
    return [
        *part("users", "users", "Customers"),
        *part("svc", "service", "Orders API", {"instances": 3}),
        *part("db", "database", "Orders DB", db_knobs if db_knobs is not None else {"size": "M"}),
        arrow("a1", "users", "svc"),
        arrow("a2", "svc", "db"),
    ]


def element(elements: list[dict[str, Any]], element_id: str) -> dict[str, Any]:
    return next(e for e in elements if e["id"] == element_id)


SCENARIO: dict[str, Any] = a_live_problem().live or {}
CHECK_IDS = [check["id"] for check in SCENARIO["checks"]]
BUDGET = next(check["inr"] for check in SCENARIO["checks"] if check["kind"] == "budget")


def check_result(check_id: str, **over: Any) -> dict[str, Any]:
    held = {
        "id": check_id,
        "held": True,
        "worst_at": None,
        "worst_value": 0.0,
        "from": None,
        "to": None,
        "of": None,
    }
    return {**held, **over}


def run_body(**over: Any) -> dict[str, Any]:
    """A summary the page could post for the shipped scenario, every check held."""
    body: dict[str, Any] = {
        "engine_version": "1",
        "scenario_version": SCENARIO["version"],
        "checks": [check_result(check_id) for check_id in CHECK_IDS],
        "cost_inr": 31650,
        "first_to_give_way": None,
    }
    body.update(over)
    return body


def breaking(body: dict[str, Any], check_id: str, **over: Any) -> dict[str, Any]:
    """``body`` with one check broken at 12:54."""
    broken = {
        "held": False,
        "worst_at": 46440,
        "worst_value": 319.5,
        "from": 46400,
        "to": 46500,
        **over,
    }
    body["checks"] = [
        check_result(c["id"], **broken) if c["id"] == check_id else c for c in body["checks"]
    ]
    return body


GIVES_WAY = {"element_id": "db", "reason": "saturated", "at": 44880}

# ------------------------------------------------------------- the settings clamp, in both languages


@pytest.mark.parametrize("case", CASES["knobs"], ids=[c["name"] for c in CASES["knobs"]])
def test_clamp_knobs_answers_every_shared_case(case: dict[str, Any]) -> None:
    clamped = clamp_knobs(case["kind"], case.get("raw", ABSENT))
    assert clamped.knobs == case["knobs"]
    assert clamped.changed is case["changed"]
    # Equal numbers are not enough: a count is a whole int (so `4.0` is stored as `4`), and zero is
    # never a float.
    for key, value in clamped.knobs.items():
        assert type(value) is type(case["knobs"][key]) or isinstance(case["knobs"][key], float), key


def test_the_shared_knob_cases_cover_every_kind_with_settings() -> None:
    assert {case["kind"] for case in CASES["knobs"]} >= {
        kind for kind, specs in KNOBS.items() if specs
    }


def test_a_count_too_big_for_a_float_is_the_maximum() -> None:
    # JavaScript reads 1e400 as infinity; Python reads the digits as an int that cannot be added to
    # 0.5 or turned into a float.
    huge = int("1" + "0" * 400)
    assert clamp_knobs("service", {"instances": huge}).knobs["instances"] == 50
    assert clamp_knobs("service", {"instances": -huge}).knobs["instances"] == 1
    assert (
        clamp_knobs("service", {"instances": 2, "autoscale_max": huge}).knobs["autoscale_max"] == 50
    )


def test_nan_is_not_a_count() -> None:
    clamped = clamp_knobs("service", {"instances": math.nan})
    assert (clamped.knobs["instances"], clamped.changed) == (2, True)


def test_a_float_that_is_whole_is_stored_as_an_int() -> None:
    knobs = clamp_knobs("service", {"instances": 4.0, "retries": 2.0}).knobs
    assert knobs["instances"] == 4 and type(knobs["instances"]) is int
    assert knobs["retries"] == 2 and type(knobs["retries"]) is int


def test_a_bool_is_not_a_count() -> None:
    # True is an int in Python and not a number in the browser.
    assert clamp_knobs("service", {"instances": True}) == (
        {**clamp_knobs("service", {}).knobs},
        True,
    )
    assert clamp_knobs("service", {"autoscale_max": True}).knobs["autoscale_max"] is None


def test_the_settings_table_is_the_one_task_2_documents() -> None:
    """kind -> (key, type, min, max, default), in the order they are read; ``int?`` may be null."""
    expected = {
        "users": [],
        "outside": [],
        "load_balancer": [],
        "cdn": [],
        "rate_limiter": [("limit_per_caller", "int", 1, 1000, 20)],
        "service": [
            ("instances", "int", 1, 50, 2),
            ("autoscale_max", "int?", 1, 50, None),
            ("timeout_ms", "int", 100, 30000, 2000),
            ("retries", "int", 0, 5, 0),
            ("shed", "bool", None, None, False),
            ("dedupe", "bool", None, None, False),
        ],
        "cache": [("size_gb", "int", 1, 64, 2)],
        "database": [("size", "size", None, None, "M"), ("standby", "bool", None, None, False)],
        "replica": [("count", "int", 1, 10, 1)],
        "queue": [
            ("durable", "bool", None, None, True),
            ("max_backlog", "int", 1000, 10000000, 100000),
        ],
        "worker": [
            ("instances", "int", 1, 50, 2),
            ("autoscale_max", "int?", 1, 50, None),
            ("retries", "int", 0, 5, 3),
            ("dedupe", "bool", None, None, False),
        ],
    }
    actual = {
        kind: [
            (s.key, s.type + ("?" if s.nullable else ""), s.low, s.high, s.default) for s in specs
        ]
        for kind, specs in KNOBS.items()
    }
    assert actual == expected
    assert set(KNOBS) == LIVE_PART_KINDS
    assert KNOBS["service"][1].min_from == "instances"
    assert KNOBS["worker"][1].min_from == "instances"


# ------------------------------------------------------------ reading a drawing, in both languages


@pytest.mark.parametrize("case", CASES["scenes"], ids=[c["name"] for c in CASES["scenes"]])
def test_read_parts_answers_every_shared_case(case: dict[str, Any]) -> None:
    read = read_parts(case["elements"])
    assert [{"id": p.id, "kind": p.kind, "label": p.label} for p in read.parts] == case["parts"]
    assert [list(call) for call in read.calls] == case["calls"]


def test_an_outside_part_with_no_text_is_named_for_the_scenario() -> None:
    elements = part("o", "outside", None, ABSENT, outside="pingly")
    assert read_parts(elements).parts[0].label == "Outside service"
    named = read_parts(elements, SCENARIO).parts[0]
    assert named.label == "Pingly"
    assert named.outside == "pingly"
    drawn = read_parts(part("o", "outside", "Pings", ABSENT, outside="pingly"), SCENARIO)
    assert drawn.parts[0].label == "Pings"


def test_read_parts_never_changes_the_elements() -> None:
    elements = drawing()
    snapshot = copy.deepcopy(elements)
    read_parts(elements, SCENARIO)
    parts_hash(elements)
    assert elements == snapshot


# ---------------------------------------------------------------------------------- the parts hash


def test_the_hash_is_sha256_hex() -> None:
    assert re.fullmatch(r"[0-9a-f]{64}", parts_hash(drawing()))
    assert re.fullmatch(r"[0-9a-f]{64}", parts_hash([]))


def test_the_hash_ignores_labels() -> None:
    renamed = drawing()
    for element in renamed:
        if element["type"] == "text":
            element["text"] = "Something else entirely"
    assert parts_hash(renamed) == parts_hash(drawing())
    assert parts_hash([e for e in drawing() if e["type"] != "text"]) == parts_hash(drawing())


def test_the_hash_ignores_element_order_and_other_drawing() -> None:
    shuffled = list(reversed(drawing()))
    assert parts_hash(shuffled) == parts_hash(drawing())
    noted = [
        *drawing(),
        {"id": "note", "type": "text", "text": "A note", "x": 4},
        {"id": "box", "type": "rectangle"},
        {
            "id": "gone",
            "type": "rectangle",
            "isDeleted": True,
            "customData": {"tr": {"kind": "cache"}},
        },
        {"id": "scribble", "type": "freedraw"},
    ]
    assert parts_hash(noted) == parts_hash(drawing())


def test_the_hash_changes_with_a_setting() -> None:
    other = drawing({"size": "L"})
    assert parts_hash(other) != parts_hash(drawing())
    standby = drawing({"size": "M", "standby": True})
    assert parts_hash(standby) != parts_hash(drawing())
    assert parts_hash(standby) != parts_hash(other)


def test_the_hash_uses_the_settings_as_clamped() -> None:
    # A saved drawing can hold any value; two that clamp to the same part are the same design.
    assert parts_hash(drawing({"size": "M", "standby": False})) == parts_hash(drawing())
    assert parts_hash(drawing({"size": "M", "standby": False, "colour": "red"})) == parts_hash(
        drawing()
    )
    one = [*part("s", "service", None, {"instances": 99})]
    two = [*part("s", "service", None, {"instances": 50})]
    three = [*part("s", "service", None, {"instances": "lots"})]
    assert parts_hash(one) == parts_hash(two)
    assert parts_hash(three) == parts_hash([*part("s", "service")])
    assert parts_hash(three) != parts_hash(two)


def test_the_hash_changes_with_a_part_a_kind_a_call_or_an_id() -> None:
    base = drawing()
    assert parts_hash([*base, *part("c", "cache")]) != parts_hash(base)
    assert parts_hash([e for e in base if e["id"] != "a2"]) != parts_hash(base)
    assert parts_hash([*base, arrow("a3", "db", "svc")]) != parts_hash(base)
    retyped = copy.deepcopy(base)
    element(retyped, "svc")["customData"]["tr"]["kind"] = "worker"
    assert parts_hash(retyped) != parts_hash(base)
    # A new id is a new part, though the shape looks the same on the board.
    renamed = copy.deepcopy(base)
    element(renamed, "svc")["id"] = "svc2"
    assert parts_hash(renamed) != parts_hash(base)


def test_deleting_a_part_changes_the_hash_and_so_does_its_outside_service() -> None:
    base = drawing()
    deleted = copy.deepcopy(base)
    element(deleted, "svc")["isDeleted"] = True
    assert parts_hash(deleted) != parts_hash(base)
    one = part("o", "outside", None, ABSENT, outside="pingly")
    two = part("o", "outside", None, ABSENT, outside="other")
    assert parts_hash(one) != parts_hash(two)


def test_an_arrow_that_is_not_joined_at_both_ends_is_not_in_the_hash() -> None:
    base = drawing()
    loose = [
        *base,
        {"id": "x", "type": "arrow", "startBinding": {"elementId": "svc"}, "endBinding": None},
    ]
    assert parts_hash(loose) == parts_hash(base)


@pytest.mark.parametrize("junk", [None, 7, "x", [1], {"a": 1}])
def test_junk_among_the_elements_is_skipped(junk: Any) -> None:
    assert parts_hash([*drawing(), junk]) == parts_hash(drawing())


# --------------------------------------------------------------------------------- parse_run


def parsed(body: Any, elements: Any = None) -> dict[str, Any]:
    return parse_run(body, SCENARIO, drawing() if elements is None else elements)


def test_a_valid_summary_is_rebuilt_from_what_it_states() -> None:
    body = breaking(run_body(first_to_give_way=GIVES_WAY), "new-status")
    body["extra"] = "ignored"
    body["checks"][0]["extra"] = "ignored too"
    result = parsed(body)
    assert result == {
        "engine_version": "1",
        "scenario_version": SCENARIO["version"],
        "checks": [
            check_result(c["id"])
            if c["id"] != "new-status"
            else check_result(
                "new-status",
                held=False,
                worst_at=46440,
                worst_value=319.5,
                **{"from": 46400, "to": 46500},
            )
            for c in SCENARIO["checks"]
        ],
        "cost_inr": 31650,
        "first_to_give_way": {
            "element_id": "db",
            "label": "Orders DB",
            "reason": "saturated",
            "at": 44880,
        },
    }
    assert body["checks"][0]["extra"] == "ignored too"  # the request is not changed


def test_checks_come_back_in_the_scenarios_order() -> None:
    body = run_body()
    body["checks"].reverse()
    assert [c["id"] for c in parsed(body)["checks"]] == CHECK_IDS


def test_the_label_is_the_drawings_never_the_requests() -> None:
    body = run_body(first_to_give_way={**GIVES_WAY, "label": "Evil\nlabel"})
    assert parsed(body)["first_to_give_way"]["label"] == "Orders DB"
    unlabelled = [e for e in drawing() if e["id"] != "db-t"]
    assert parsed(body, unlabelled)["first_to_give_way"]["label"] == "Database"


def test_a_part_can_be_named_that_the_engine_would_have_left_out() -> None:
    # Reading a drawing for the hash and the label needs no scenario: every part counts.
    elements = [*drawing(), *part("u2", "users", "Second customers")]
    body = run_body(first_to_give_way={**GIVES_WAY, "element_id": "u2"})
    assert parsed(body, elements)["first_to_give_way"]["label"] == "Second customers"


def test_whole_numbers_written_with_a_point_are_stored_as_ints() -> None:
    body = breaking(
        run_body(cost_inr=31650.0, first_to_give_way={**GIVES_WAY, "at": 44880.0}), "once"
    )
    body["checks"][0].update(worst_at=10.0, **{"from": 5.0, "to": 20.0, "of": 400.0})
    result = parsed(body)
    first = result["checks"][0]
    assert [type(first[k]) for k in ("worst_at", "from", "to", "of")] == [int] * 4
    assert type(result["cost_inr"]) is int
    assert type(result["first_to_give_way"]["at"]) is int
    assert type(first["worst_value"]) is float


def refuse(change: Callable[[dict[str, Any]], Any], match: str, elements: Any = None) -> None:
    body = run_body(first_to_give_way=dict(GIVES_WAY))
    breaking(body, "once")
    change(body)
    with pytest.raises(ValueError, match=match):
        parsed(body, elements)


def test_a_body_that_is_not_an_object_is_refused() -> None:
    for junk in (None, 5, "run", [run_body()]):
        with pytest.raises(ValueError, match="could not be read"):
            parsed(junk)


@pytest.mark.parametrize("version", ["2", "", "1.0", 1, None, ["1"]])
def test_an_unknown_engine_version_is_refused(version: Any) -> None:
    refuse(lambda b: b.update(engine_version=version), "engine version")


def test_the_engine_versions_the_server_knows() -> None:
    assert sorted(ENGINE_VERSIONS) == ["1"]


@pytest.mark.parametrize("version", [SCENARIO["version"] + 1, 0, "1", None, True, 1.5])
def test_a_scenario_version_that_is_not_the_problems_is_refused(version: Any) -> None:
    refuse(lambda b: b.update(scenario_version=version), "another version")


def test_the_check_ids_must_be_exactly_the_scenarios() -> None:
    refuse(lambda b: b["checks"].pop(), "problem's checks")
    refuse(lambda b: b["checks"].append(check_result("extra")), "problem's checks")
    refuse(lambda b: b["checks"][0].update(id="renamed"), "problem's checks")
    refuse(lambda b: b["checks"].__setitem__(1, dict(b["checks"][0])), "problem's checks")
    refuse(lambda b: b.update(checks=[]), "problem's checks")
    refuse(lambda b: b.update(checks="all"), "problem's checks")
    refuse(lambda b: b.update(checks=[1, 2, 3, 4, 5]), "problem's checks")
    refuse(lambda b: b.pop("checks"), "problem's checks")


@pytest.mark.parametrize("held", ["true", 1, None, 0])
def test_a_check_that_did_not_say_held_or_not_is_refused(held: Any) -> None:
    refuse(lambda b: b["checks"][1].update(held=held), "once|new-status")


@pytest.mark.parametrize("value", [-1, -0.001, math.nan, math.inf, -math.inf, "5", None, True, [1]])
def test_a_worst_value_that_is_not_a_finite_number_from_zero_is_refused(value: Any) -> None:
    refuse(lambda b: b["checks"][0].update(worst_value=value), "worst value")


def test_a_worst_value_too_large_for_a_float_is_refused() -> None:
    refuse(lambda b: b["checks"][0].update(worst_value=10**400), "worst value")


def test_a_worst_value_and_a_total_are_held_to_a_trillion() -> None:
    refuse(lambda b: b["checks"][0].update(worst_value=1.0e12 + 1e5), "worst value")
    refuse(lambda b: b["checks"][0].update(worst_value=1e13, of=10**13), "worst value")
    refuse(lambda b: b["checks"][0].update(worst_value=10.0, of=10**12 + 1), "total")
    body = run_body()
    body["checks"][0].update(worst_value=1.0e12, of=10**12)
    assert parsed(body)["checks"][0]["worst_value"] == 1.0e12


@pytest.mark.parametrize("field", ["worst_at", "from", "to"])
@pytest.mark.parametrize("value", [-1, 86_400, 100_000, 1.5, math.nan, math.inf, "100", True, [3]])
def test_a_time_outside_the_day_is_refused(field: str, value: Any) -> None:
    refuse(lambda b: b["checks"][0].update({field: value}), "second of the day")


@pytest.mark.parametrize("field", ["worst_at", "from", "to"])
@pytest.mark.parametrize("value", [0, 86_399])
def test_the_first_and_last_second_of_the_day_are_times(field: str, value: int) -> None:
    body = run_body()
    body["checks"][0].update({field: value})
    if field == "from":
        body["checks"][0]["to"] = value
    if field == "to":
        body["checks"][0]["from"] = value
    assert parsed(body)["checks"][0][field] == value


def test_from_after_to_is_refused_and_from_equal_to_is_not() -> None:
    refuse(lambda b: b["checks"][0].update({"from": 500, "to": 499}), "starts after")
    body = run_body()
    body["checks"][0].update({"from": 500, "to": 500})
    assert parsed(body)["checks"][0]["to"] == 500


def test_a_check_with_only_one_end_of_its_span_is_taken_as_it_is() -> None:
    body = run_body()
    body["checks"][0].update({"from": 500, "to": None})
    assert parsed(body)["checks"][0]["to"] is None


def test_of_below_the_worst_value_is_refused_where_both_count() -> None:
    refuse(lambda b: b["checks"][0].update(worst_value=10.0, of=9), "smaller than")
    for fine in ({"worst_value": 10.0, "of": 10}, {"worst_value": 10.0, "of": 11},
                 {"worst_value": 0.0, "of": 0}, {"worst_value": 10.0, "of": None}):  # fmt: skip
        body = run_body()
        body["checks"][0].update(fine)
        parsed(body)
    for junk in (-1, math.nan, math.inf, "9", True, 1.5):
        refuse(lambda b, j=junk: b["checks"][0].update(of=j), "total")  # type: ignore[misc]


@pytest.mark.parametrize("cost", [-1, 10_000_001, math.nan, math.inf, 1.5, "100", None, True])
def test_a_cost_that_is_not_a_whole_number_of_rupees_up_to_ten_million_is_refused(
    cost: Any,
) -> None:
    refuse(lambda b: b.update(cost_inr=cost), "cost")


def test_the_cost_limits_are_allowed() -> None:
    assert parsed(run_body(cost_inr=0))["cost_inr"] == 0
    over = breaking(run_body(cost_inr=10_000_000), "cost", worst_at=None, worst_value=10_000_000)
    assert parsed(over)["cost_inr"] == 10_000_000


def test_a_budget_verdict_that_is_not_the_cost_against_the_budget_is_refused() -> None:
    """The verdict is arithmetic: the cost against the scenario's budget, at one rupee over."""
    # Held, but the cost is over the budget.
    refuse(lambda b: b.update(cost_inr=BUDGET + 1), "budget check")
    # Broke, but the cost is within the budget.
    refuse(
        lambda b: b.update(
            checks=[{**c, "held": False} if c["id"] == "cost" else c for c in b["checks"]]
        ),
        "budget check",
    )


def test_a_budget_verdict_that_is_the_cost_against_the_budget_is_accepted_at_the_edge() -> None:
    assert parsed(run_body(cost_inr=BUDGET))["cost_inr"] == BUDGET  # exactly the budget holds
    over = breaking(run_body(cost_inr=BUDGET + 1), "cost", worst_at=None, worst_value=BUDGET + 1)
    assert parsed(over)["cost_inr"] == BUDGET + 1  # one rupee over breaks


def test_a_refused_budget_verdict_says_a_sentence_the_person_can_act_on() -> None:
    with pytest.raises(ValueError) as caught:
        parsed(run_body(cost_inr=BUDGET + 1))
    assert str(caught.value).endswith("Reload the page and run again.")


def test_the_part_that_gave_way_must_be_a_part_in_the_drawing() -> None:
    elements = [
        *drawing(),
        {"id": "note", "type": "text", "text": "A note"},
        {"id": "plain", "type": "rectangle"},
        {
            "id": "dead",
            "type": "rectangle",
            "isDeleted": True,
            "customData": {"tr": {"kind": "cache"}},
        },
    ]
    for named in ("nope", "note", "plain", "dead", "a1", "", 5, None, ["db"]):
        body = run_body(first_to_give_way={**GIVES_WAY, "element_id": named})
        with pytest.raises(ValueError, match=r"not in your saved drawing|first to give way"):
            parsed(body, elements)


def test_the_first_to_give_way_has_a_known_reason_and_a_time_of_the_day() -> None:
    for reason in ("slow", "", None, 5, "Saturated"):
        with pytest.raises(ValueError, match="reason"):
            parsed(run_body(first_to_give_way={**GIVES_WAY, "reason": reason}))
    for reason in ("saturated", "down", "outside_down", "retry_storm"):
        parsed(run_body(first_to_give_way={**GIVES_WAY, "reason": reason}))
    for at in (-1, 86_400, 1.5, math.nan, None, "3", True):
        with pytest.raises(ValueError, match="second of the day"):
            parsed(run_body(first_to_give_way={**GIVES_WAY, "at": at}))
    for junk in ("db", 5, [GIVES_WAY], {}):
        with pytest.raises(ValueError, match="first to give way"):
            parsed(run_body(first_to_give_way=junk))


def test_a_run_of_a_drawing_with_no_parts_can_name_none() -> None:
    parsed(run_body(), [])
    with pytest.raises(ValueError, match="not in your saved drawing"):
        parsed(run_body(first_to_give_way=GIVES_WAY), [])


# -------------------------------------------------------------------------------- the view


def stored_run(**over: Any) -> dict[str, Any]:
    """What ``record_run`` keeps for ``drawing()`` after one run."""
    body = parsed(run_body(first_to_give_way=GIVES_WAY))
    stored: dict[str, Any] = {
        **body,
        "at": "2026-11-03T06:00:00+00:00",
        "runs": 1,
        "parts_hash": parts_hash(drawing()),
    }
    stored.update(over)
    return stored


def test_the_view_counts_the_checks_and_names_the_budget() -> None:
    body = breaking(run_body(), "once")
    stored = stored_run(checks=parsed(body)["checks"])
    view = live_run_view(stored, SCENARIO, drawing())
    assert view is not None
    assert (view["held"], view["total"], view["budget_inr"], view["runs"]) == (4, 5, BUDGET, 1)
    assert view["at"] == "2026-11-03T06:00:00+00:00"
    assert view["cost_inr"] == 31650
    assert view["first_to_give_way"] == stored["first_to_give_way"]
    assert view["current"] is True
    assert [c["id"] for c in view["checks"]] == CHECK_IDS
    assert set(view) == {
        "at", "runs", "held", "total", "checks", "cost_inr", "budget_inr",
        "first_to_give_way", "current",
    }  # fmt: skip


def test_the_view_is_not_current_once_the_parts_change_and_is_after_a_rename() -> None:
    stored = stored_run()
    changed = drawing({"size": "L"})
    view = live_run_view(stored, SCENARIO, changed)
    assert view is not None and view["current"] is False
    assert view["checks"] == live_run_view(stored, SCENARIO, drawing())["checks"]  # type: ignore[index]
    renamed = drawing()
    element(renamed, "db-t")["text"] = "Orders store"
    other = live_run_view(stored, SCENARIO, renamed)
    assert other is not None and other["current"] is True


def test_the_view_is_not_current_for_another_scenario_version_or_unknown_engine() -> None:
    for over in ({"scenario_version": SCENARIO["version"] + 1}, {"engine_version": "2"}):
        view = live_run_view(stored_run(**over), SCENARIO, drawing())
        assert view is not None and view["current"] is False


def test_the_view_has_no_budget_when_the_scenario_has_none() -> None:
    plain = copy.deepcopy(SCENARIO)
    plain["checks"] = [c for c in plain["checks"] if c["kind"] != "budget"]
    view = live_run_view(stored_run(), plain, drawing())
    assert view is not None and view["budget_inr"] is None


def test_the_view_is_nothing_without_a_run_or_a_scenario() -> None:
    assert live_run_view(None, SCENARIO, drawing()) is None
    assert live_run_view("junk", SCENARIO, drawing()) is None
    assert live_run_view(stored_run(), None, drawing()) is None


def test_the_view_of_a_cleared_drawing_is_not_current() -> None:
    view = live_run_view(stored_run(), SCENARIO, [])
    assert view is not None and view["current"] is False


# ------------------------------------------------------------------------------- the service


@pytest.fixture(autouse=True)
def lists(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(daily, "load_catalogue", lambda: (QUESTION,))
    monkeypatch.setattr(daily, "load_problems", lambda: LIVE_PROBLEMS)


def live_problem(number: int) -> DesignProblem:
    shipped = a_live_problem()
    return replace(problem(number), must_handle=shipped.must_handle, live=shipped.live)


LIVE_PROBLEMS = (live_problem(1), live_problem(2))


@pytest_asyncio.fixture
async def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Db]:
    await CacheBackend.reset()
    path = tmp_path / "live-run.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{path.as_posix()}")

    @event.listens_for(engine.sync_engine, "connect")
    def _foreign_keys_on(dbapi_connection: Any, _record: Any) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    tables = [
        Base.metadata.tables[name]
        for name in (
            "users",
            "resumes",
            "profiles",
            "practice_days",
            "practice_settings",
            "practice_design_answers",
        )
    ]
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all, tables=tables)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(daily, "AsyncSessionLocal", factory)
    monkeypatch.setattr(design, "AsyncSessionLocal", factory)
    yield Db(engine=engine, factory=factory, path=path)
    await engine.dispose()


@pytest_asyncio.fixture
async def asha(db: Db) -> str:
    return str(await add_user(db))


@pytest_asyncio.fixture
async def ben(db: Db) -> str:
    return str(await add_user(db, "ben"))


async def todays_slug(user: str, now: datetime = TUESDAY) -> str:
    return str((await daily.today(user, now=now))["design"]["slug"])


async def drawn(user: str, elements: list[Any] | None = None, now: datetime = TUESDAY) -> str:
    """Save a drawing to today's problem, as the page does before it posts a run."""
    slug = await todays_slug(user, now)
    await design.save_answer(
        user, slug, drawing() if elements is None else elements, "Why.", now=now
    )
    return slug


async def stored_of(db: Db) -> dict[str, Any] | None:
    (answer,) = await answers_of(db)
    return answer.live_run


async def test_a_valid_run_is_stored_returned_current_and_marks_the_day_done(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha)
    assert [row.done_at for row in await days_of(db)] == [None]
    later = TUESDAY + timedelta(minutes=5)
    body = breaking(run_body(first_to_give_way=GIVES_WAY), "new-status")
    result = await design.record_run(asha, slug, body, later)

    assert result["runs"] == 1
    assert (result["held"], result["total"]) == (4, 5)
    assert result["current"] is True
    assert result["cost_inr"] == 31650
    assert result["budget_inr"] == BUDGET
    assert result["at"] == later.isoformat()
    assert result["first_to_give_way"] == {
        "element_id": "db",
        "label": "Orders DB",
        "reason": "saturated",
        "at": 44880,
    }
    assert [c["id"] for c in result["checks"]] == CHECK_IDS

    stored = await stored_of(db)
    assert stored is not None
    assert stored["parts_hash"] == parts_hash(drawing())
    assert (stored["engine_version"], stored["scenario_version"]) == ("1", SCENARIO["version"])
    (day,) = await days_of(db)
    assert day.done_at is not None


def starting_parts() -> list[dict[str, Any]]:
    """What a live problem's board holds before the person has drawn anything: Users, and each
    outside service the scenario names. The page places them and autosaves them."""
    outside = [
        element
        for item in SCENARIO["outside"]
        for element in part(f"out-{item['id']}", "outside", item["label"], outside=item["id"])
    ]
    return [*part("users", "users", "Customers"), *outside]


def test_a_drawing_is_a_design_with_a_part_of_its_own_and_a_call_between_parts() -> None:
    assert has_a_design(drawing()) is True
    assert has_a_design([]) is False
    assert has_a_design(starting_parts()) is False
    # A part of its own with no call to or from it is not yet a design.
    assert has_a_design([*starting_parts(), *part("svc", "service", "Orders API")]) is False
    # A call between starting parts alone is not a design either.
    only_starting = [*starting_parts(), arrow("a0", "users", f"out-{SCENARIO['outside'][0]['id']}")]
    assert has_a_design(only_starting) is False
    # One part and one call to it is the least that is.
    least = [*part("users", "users"), *part("svc", "service"), arrow("a1", "users", "svc")]
    assert has_a_design(least) is True
    # An arrow to a deleted part stands for nothing.
    gone = [*part("users", "users"), *part("svc", "service"), arrow("a1", "users", "svc")]
    gone[2]["isDeleted"] = True
    assert has_a_design(gone) is False
    assert has_a_design("junk") is False  # type: ignore[arg-type]


async def test_a_run_on_a_board_of_starting_parts_is_stored_but_does_not_mark_the_day_done(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha, starting_parts())
    result = await design.record_run(asha, slug, run_body(), TUESDAY + timedelta(minutes=2))
    assert result["runs"] == 1 and result["current"] is True
    stored = await stored_of(db)
    assert stored is not None and stored["runs"] == 1
    (day,) = await days_of(db)
    assert day.done_at is None
    today = await daily.today(asha, now=TUESDAY + timedelta(minutes=3))
    assert today["done_at"] is None and today["swaps_left"] == 1  # the swap is still there


async def test_a_run_of_a_board_with_a_part_and_no_call_does_not_mark_the_day_done(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha, [*starting_parts(), *part("svc", "service", "Orders API")])
    await design.record_run(asha, slug, run_body(), TUESDAY)
    (day,) = await days_of(db)
    assert day.done_at is None


async def test_a_board_drawn_after_a_blank_run_is_credited_by_the_next_run(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha, starting_parts())
    first = TUESDAY + timedelta(minutes=1)
    await design.record_run(asha, slug, run_body(), first)
    assert [row.done_at for row in await days_of(db)] == [None]
    await design.save_answer(asha, slug, drawing(), "Why.", now=TUESDAY)
    later = first + timedelta(minutes=5)
    result = await design.record_run(asha, slug, run_body(), later)
    assert result["runs"] == 2
    (day,) = await days_of(db)
    assert day.done_at is not None and day.done_at.replace(tzinfo=UTC) == later


async def test_a_run_marks_the_day_done_once_and_keeps_the_first_moment(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    first = TUESDAY + timedelta(minutes=1)
    await design.record_run(asha, slug, run_body(), first)
    await design.record_run(asha, slug, run_body(), first + timedelta(minutes=9))
    (day,) = await days_of(db)
    assert day.done_at is not None and day.done_at.replace(tzinfo=UTC) == first


async def test_a_second_run_counts_up_and_replaces_the_first(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    await design.record_run(asha, slug, breaking(run_body(), "once"), TUESDAY)
    second = await design.record_run(asha, slug, run_body(cost_inr=1000), TUESDAY)
    third = await design.record_run(asha, slug, run_body(cost_inr=2000), TUESDAY)
    assert (second["runs"], third["runs"]) == (2, 3)
    assert (second["held"], third["held"]) == (5, 5)
    stored = await stored_of(db)
    assert stored is not None and stored["runs"] == 3 and stored["cost_inr"] == 2000


@pytest.mark.parametrize("before", [-5, -1, 0, True, False, "3", 2.5, None, [4]])
async def test_a_stored_count_that_is_not_a_positive_whole_number_starts_again_at_one(
    db: Db, asha: str, before: Any
) -> None:
    """A row edited by hand must not turn the next run into a 500 after the write."""
    slug = await drawn(asha)
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
        row.live_run = {"runs": before, "checks": []}
        await session.commit()
    result = await design.record_run(asha, slug, run_body(), TUESDAY)
    assert result["runs"] == 1
    stored = await stored_of(db)
    assert stored is not None and stored["runs"] == 1


async def test_a_stored_count_that_is_a_positive_whole_number_goes_on_from_there(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha)
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
        row.live_run = {"runs": 4, "checks": []}
        await session.commit()
    assert (await design.record_run(asha, slug, run_body(), TUESDAY))["runs"] == 5


async def test_a_run_changes_nothing_else_about_the_answer(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    before = (await answers_of(db))[0]
    saved_at = before.updated_at
    await design.record_run(asha, slug, run_body(), TUESDAY + timedelta(hours=1))
    (after,) = await answers_of(db)
    assert after.scene == before.scene and after.reasoning == before.reasoning
    assert after.scores is None and after.feedback_at is None
    assert after.updated_at == saved_at  # the drawing was not saved again
    page = await design.read_page(asha, slug, now=TUESDAY + timedelta(hours=2))
    assert page["answer"]["saved_at"] == design._iso(saved_at)


async def test_the_page_returns_the_run_and_whether_it_is_current(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    before = await design.read_page(asha, slug, now=TUESDAY)
    assert before["answer"]["live_run"] is None
    await design.record_run(asha, slug, run_body(first_to_give_way=GIVES_WAY), TUESDAY)
    page = await design.read_page(asha, slug, now=TUESDAY)
    assert page["answer"]["live_run"]["current"] is True
    assert page["answer"]["live_run"]["first_to_give_way"]["label"] == "Orders DB"

    # The drawing changes in another tab: the stored run is of an earlier drawing.
    await design.save_answer(asha, slug, drawing({"size": "L"}), "Why.", now=TUESDAY)
    changed = await design.read_page(asha, slug, now=TUESDAY)
    assert changed["answer"]["live_run"]["current"] is False
    assert changed["answer"]["live_run"]["runs"] == 1
    assert changed["answer"]["live_run"]["first_to_give_way"]["label"] == "Orders DB"

    # Put back, it is the same design again; renamed, it still is.
    await design.save_answer(asha, slug, drawing(), "Why.", now=TUESDAY)
    renamed = drawing()
    element(renamed, "db-t")["text"] = "Orders store"
    await design.save_answer(asha, slug, renamed, "Why.", now=TUESDAY)
    again = await design.read_page(asha, slug, now=TUESDAY)
    assert again["answer"]["live_run"]["current"] is True


async def test_a_run_of_a_drawing_changed_and_saved_before_the_post_uses_the_stored_drawing(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha)
    await design.save_answer(asha, slug, drawing({"size": "L"}), "Why.", now=TUESDAY)
    await design.record_run(asha, slug, run_body(), TUESDAY)
    stored = await stored_of(db)
    assert stored is not None and stored["parts_hash"] == parts_hash(drawing({"size": "L"}))


async def test_a_closed_answer_cannot_take_a_run(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    with pytest.raises(PracticeConflict):
        await design.record_run(asha, slug, run_body(), AFTER_SIX)
    assert await stored_of(db) is None
    page = await design.read_page(asha, slug, now=AFTER_SIX)
    assert page["editable"] is False and page["answer"]["live_run"] is None


async def test_a_run_before_the_answer_closes_is_still_open_before_six(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    before_six = datetime(2026, 11, 3, 23, 30, tzinfo=UTC)
    result = await design.record_run(asha, slug, run_body(), before_six)
    assert result["runs"] == 1


async def test_a_stored_run_is_still_shown_after_the_answer_closes(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    await design.record_run(asha, slug, run_body(), TUESDAY)
    page = await design.read_page(asha, slug, now=AFTER_SIX)
    assert page["editable"] is False
    assert page["answer"]["live_run"]["current"] is True


async def test_another_persons_answer_is_a_404(db: Db, asha: str, ben: str) -> None:
    bens = await todays_slug(ben)
    other = next(p.slug for p in LIVE_PROBLEMS if p.slug != bens)
    await add_answer(db, asha, date(2026, 10, 1), other, scene=drawing())
    with pytest.raises(PracticeNotFound):
        await design.record_run(ben, other, run_body(), TUESDAY)
    assert (await answers_of(db))[0].live_run is None


async def test_one_persons_run_never_lands_on_anothers_answer(db: Db, asha: str, ben: str) -> None:
    slug = await drawn(asha)
    # Ben is not asked for a drawing of his own to run, or has none of this problem: either way the
    # run has nowhere to go, and Asha's answer is as it was.
    with pytest.raises((PracticeNotFound, PracticeInvalid)):
        await design.record_run(ben, slug, run_body(), TUESDAY)
    assert await stored_of(db) is None
    assert [row.done_at for row in await days_of(db)] == [None]


async def test_a_run_with_no_saved_drawing_asks_for_one(db: Db, asha: str) -> None:
    slug = await todays_slug(asha)
    with pytest.raises(PracticeInvalid, match="Save your drawing"):
        await design.record_run(asha, slug, run_body(), TUESDAY)
    assert await days_of(db) == []
    assert await answers_of(db) == []


async def test_a_cleared_drawing_cannot_take_a_run(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
        row.scene = None
        await session.commit()
    with pytest.raises(PracticeInvalid, match="Save your drawing"):
        await design.record_run(asha, slug, run_body(), TUESDAY)


async def test_a_problem_that_is_not_in_the_list_is_a_404(db: Db, asha: str) -> None:
    with pytest.raises(PracticeNotFound):
        await design.record_run(asha, "no-such-problem", run_body(), TUESDAY)


async def test_a_problem_with_no_scenario_is_a_404(
    db: Db, asha: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    plain = replace(LIVE_PROBLEMS[0], live=None)
    monkeypatch.setattr(daily, "load_problems", lambda: (plain,))
    slug = await drawn(asha)
    with pytest.raises(PracticeNotFound):
        await design.record_run(asha, slug, run_body(), TUESDAY)
    assert await stored_of(db) is None
    assert [row.done_at for row in await days_of(db)] == [None]


async def test_a_refused_run_stores_nothing_and_marks_nothing_done(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    for body in (
        run_body(engine_version="2"),
        run_body(scenario_version=99),
        run_body(cost_inr=-1),
        run_body(first_to_give_way={**GIVES_WAY, "element_id": "nope"}),
        {"checks": []},
    ):
        with pytest.raises(PracticeInvalid):
            await design.record_run(asha, slug, body, TUESDAY)
    assert await stored_of(db) is None
    assert [row.done_at for row in await days_of(db)] == [None]


async def test_a_refused_run_leaves_the_earlier_one(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    await design.record_run(asha, slug, run_body(cost_inr=111), TUESDAY)
    with pytest.raises(PracticeInvalid):
        await design.record_run(asha, slug, run_body(cost_inr=-5), TUESDAY)
    stored = await stored_of(db)
    assert stored is not None and (stored["runs"], stored["cost_inr"]) == (1, 111)


async def test_the_label_in_a_run_comes_from_the_stored_drawing(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    body = run_body(first_to_give_way={**GIVES_WAY, "label": "From the request"})
    result = await design.record_run(asha, slug, body, TUESDAY)
    assert result["first_to_give_way"]["label"] == "Orders DB"
    stored = await stored_of(db)
    assert stored is not None and stored["first_to_give_way"]["label"] == "Orders DB"


async def test_a_run_does_not_touch_stored_feedback(db: Db, asha: str) -> None:
    slug = await drawn(asha)
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
        row.scores = {"scale": 7}
        row.total = 70
        row.feedback_at = TUESDAY
        await session.commit()
    await design.record_run(asha, slug, run_body(), TUESDAY)
    (answer,) = await answers_of(db)
    assert answer.scores == {"scale": 7} and answer.total == 70


async def test_prune_clears_a_run_with_the_drawing_and_keeps_a_recent_one(
    db: Db, asha: str
) -> None:
    slug = await drawn(asha)
    await design.record_run(asha, slug, run_body(), TUESDAY)
    old_day = TUESDAY_DAY - timedelta(days=200)
    await add_answer(db, asha, old_day, "old-problem", scene=drawing())
    async with db.factory() as session:
        old = (
            await session.execute(
                select(PracticeDesignAnswer).where(
                    PracticeDesignAnswer.question_slug == "old-problem"
                )
            )
        ).scalar_one()
        old.live_run = {"runs": 1, "checks": []}
        await session.commit()

    await design.prune_answers(TUESDAY)

    async with db.factory() as session:
        rows = {
            row.question_slug: row
            for row in (await session.execute(select(PracticeDesignAnswer))).scalars()
        }
    assert rows["old-problem"].scene is None and rows["old-problem"].live_run is None
    assert rows[slug].live_run is not None and rows[slug].scene is not None


async def test_prune_clears_a_run_whose_drawing_was_already_gone(db: Db, asha: str) -> None:
    await add_answer(db, asha, TUESDAY_DAY - timedelta(days=300), "older", scene=None)
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
        row.reasoning = None
        row.live_run = {"runs": 1, "checks": []}
        await session.commit()
    await design.prune_answers(TUESDAY)
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
    assert row.live_run is None


async def test_mark_done_is_the_one_statement_feedback_and_a_run_share(db: Db, asha: str) -> None:
    await drawn(asha)
    first = TUESDAY + timedelta(minutes=3)
    async with db.factory() as session:
        (day,) = (await session.execute(select(PracticeDay))).scalars().all()
        await design.mark_done(session, day.user_id, day.day, first)
        await design.mark_done(session, day.user_id, day.day, first + timedelta(hours=1))
        await session.commit()
    (marked,) = await days_of(db)
    assert marked.done_at is not None and marked.done_at.replace(tzinfo=UTC) == first


# ------------------------------------------------------------------------------------- the route


@pytest_asyncio.fixture
async def client(asha: str, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[AsyncClient]:
    from api.main import app

    monkeypatch.setattr(daily, "kind_for_day", lambda _day: "design")
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {_token(asha)}"},
    ) as signed_in:
        yield signed_in


async def saved(client: AsyncClient) -> str:
    today = (await client.get("/api/v1/practice/today")).json()
    slug = str(today["design"]["slug"])
    put = await client.put(
        f"/api/v1/practice/design/{slug}/answer", json={"elements": drawing(), "reasoning": "Why."}
    )
    assert put.status_code == 200
    return slug


async def test_the_route_stores_a_run_and_answers_with_it(client: AsyncClient, db: Db) -> None:
    slug = await saved(client)
    body = breaking(run_body(first_to_give_way=GIVES_WAY), "new-status")
    response = await client.post(f"/api/v1/practice/design/{slug}/run", json=body)
    assert response.status_code == 200
    sent = response.json()
    assert sent["runs"] == 1 and sent["current"] is True
    assert (sent["held"], sent["total"], sent["budget_inr"]) == (4, 5, BUDGET)
    broken = next(c for c in sent["checks"] if c["id"] == "new-status")
    assert broken["from"] == 46400 and broken["to"] == 46500  # the keys keep their JSON names
    assert "from_" not in broken
    assert sent["first_to_give_way"]["label"] == "Orders DB"

    page = (await client.get(f"/api/v1/practice/design/{slug}")).json()
    assert page["answer"]["live_run"] == sent
    assert page["done"] is True


async def test_the_route_says_why_in_a_sentence_for_a_run_it_refuses(client: AsyncClient) -> None:
    slug = await saved(client)
    url = f"/api/v1/practice/design/{slug}/run"
    response = await client.post(url, json=run_body(cost_inr=10_000_001))
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str) and "cost" in response.json()["detail"]
    response = await client.post(url, json=run_body(engine_version="9"))
    assert response.status_code == 422 and "engine version" in response.json()["detail"]
    nan = json.dumps(run_body()).replace('"worst_value": 0.0', '"worst_value": NaN', 1)
    response = await client.post(
        url, content=nan.encode(), headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422
    assert "worst value" in str(response.json()["detail"])


async def test_the_route_refuses_a_body_that_is_not_a_summary(client: AsyncClient) -> None:
    slug = await saved(client)
    url = f"/api/v1/practice/design/{slug}/run"
    assert (await client.post(url, json={})).status_code == 422
    assert (await client.post(url, json=[1])).status_code == 422
    short = run_body()
    short["checks"][0].pop("from")
    assert (await client.post(url, json=short)).status_code == 422
    too_many = run_body(checks=[check_result(f"c{i}") for i in range(500)])
    assert (await client.post(url, json=too_many)).status_code == 422


async def test_the_route_is_a_409_on_a_closed_answer_and_a_404_for_an_unknown_problem(
    client: AsyncClient, asha: str, db: Db
) -> None:
    slug = await saved(client)
    other = next(p.slug for p in LIVE_PROBLEMS if p.slug != slug)
    unknown = await client.post(f"/api/v1/practice/design/{other}/run", json=run_body())
    assert unknown.status_code == 404
    gone = await client.post("/api/v1/practice/design/nope/run", json=run_body())
    assert gone.status_code == 404
    # Swapped away for another problem, the answer is no longer the day's: closed.
    assert (await client.post("/api/v1/practice/today/swap")).status_code == 200
    closed = await client.post(f"/api/v1/practice/design/{slug}/run", json=run_body())
    assert closed.status_code == 409
    assert (await answers_of(db))[0].live_run is None


async def test_the_route_needs_a_token(asha: str) -> None:
    from api.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as anonymous:
        response = await anonymous.post("/api/v1/practice/design/x/run", json=run_body())
    assert response.status_code in (401, 403)


# ------------------------------------------------- a stored run that does not read back


def _without(key: str) -> Callable[[dict[str, Any]], Any]:
    return lambda stored: stored.pop(key)


def _put(key: str, value: Any) -> Callable[[dict[str, Any]], Any]:
    return lambda stored: stored.__setitem__(key, value)


def _in_check(**over: Any) -> Callable[[dict[str, Any]], Any]:
    return lambda stored: stored["checks"][0].update(over)


def _in_give_way(**over: Any) -> Callable[[dict[str, Any]], Any]:
    return lambda stored: stored["first_to_give_way"].update(over)


def _without_in_give_way(key: str) -> Callable[[dict[str, Any]], Any]:
    return lambda stored: stored["first_to_give_way"].pop(key)


#: A stored run as the database might hold it after someone edited the row by hand, or a bug wrote
#: it: each is a change to a good one that ``record_run`` could never have made.
CORRUPT: dict[str, Callable[[dict[str, Any]], Any]] = {
    "no checks key": _without("checks"),
    "checks is a string": _put("checks", "all of them"),
    "checks is empty": _put("checks", []),
    "a check is a number": _put("checks", [7]),
    "a check has no id": lambda s: s["checks"][0].pop("id"),
    "a check id that is not a string": _in_check(id=5),
    "a check id too long for the page": _in_check(id="x" * 100),
    "a check has no held": lambda s: s["checks"][0].pop("held"),
    "held is a word": _in_check(held="yes"),
    "worst value is a string": _in_check(worst_value="12"),
    "worst value is infinite": _in_check(worst_value=float("inf")),
    "worst value is not a number": _in_check(worst_value=float("nan")),
    "worst value is negative": _in_check(worst_value=-1),
    "a time outside the day": _in_check(worst_at=86_400),
    "a fractional time": _in_check(worst_at=1.5),
    "a total below the worst value": _in_check(worst_value=10.0, of=3),
    "no at": _without("at"),
    "at is a number": _put("at", 1234),
    "no runs": _without("runs"),
    "runs is a string": _put("runs", "3"),
    "runs is zero": _put("runs", 0),
    "runs is a bool": _put("runs", True),
    "no cost": _without("cost_inr"),
    "cost is a string": _put("cost_inr", "31650"),
    "cost is fractional": _put("cost_inr", 1.5),
    "cost is negative": _put("cost_inr", -1),
    "give way is a list": _put("first_to_give_way", ["db"]),
    "give way is a string": _put("first_to_give_way", "db"),
    "give way is empty": _put("first_to_give_way", {}),
    "give way has an unknown reason": _in_give_way(reason="slow"),
    "give way has no label": _without_in_give_way("label"),
    "give way label is a number": _in_give_way(label=5),
    "give way has no element id": _without_in_give_way("element_id"),
    "give way time outside the day": _in_give_way(at=-1),
}


def corrupt(change: Callable[[dict[str, Any]], Any]) -> dict[str, Any]:
    stored = copy.deepcopy(stored_run())
    change(stored)
    return stored


def test_a_good_stored_run_reads_back_and_a_corrupt_one_is_none() -> None:
    assert live_run_view(stored_run(), SCENARIO, drawing()) is not None
    # No scenario, or no run, is no run as it always was.
    assert live_run_view(None, SCENARIO, drawing()) is None
    assert live_run_view(stored_run(), None, drawing()) is None


@pytest.mark.parametrize("name", list(CORRUPT))
def test_a_stored_run_that_does_not_read_back_is_no_run(name: str) -> None:
    stored = corrupt(CORRUPT[name])
    assert live_run_view(stored, SCENARIO, drawing()) is None
    with pytest.raises(StoredRunError):
        run_view(stored, SCENARIO, drawing())


@pytest.mark.parametrize("stored", [[], [1, 2], "a run", 7, 1.5, True])
def test_a_stored_value_that_is_not_an_object_is_no_run(stored: Any) -> None:
    assert live_run_view(stored, SCENARIO, drawing()) is None


def test_what_record_run_writes_always_reads_back() -> None:
    # The read is as strict as the write: a run `parse_run` accepted, stored with its extras, is read.
    body = breaking(run_body(first_to_give_way=GIVES_WAY), "once", of=400.0, worst_value=319.5)
    stored = {
        **parsed(body),
        "at": "2026-11-03T06:00:00+00:00",
        "runs": 4,
        "parts_hash": parts_hash(drawing()),
    }
    view = run_view(stored, SCENARIO, drawing())
    assert view["runs"] == 4 and view["current"] is True and view["total"] == len(CHECK_IDS)
    assert view["checks"][0]["of"] == 400 and view["checks"][0]["worst_value"] == 319.5


async def store_raw(db: Db, value: Any) -> None:
    """Put ``value`` in the one answer's ``live_run``, as a hand edit of the row would."""
    async with db.factory() as session:
        row = (await session.execute(select(PracticeDesignAnswer))).scalar_one()
        row.live_run = value
        await session.commit()


#: Three ways a row can be wrong that a person's page must survive: keys missing, a value of the
#: wrong type that a schema would refuse, and no object at all.
SHAPES_ON_THE_PAGE: dict[str, Any] = {
    "keys missing": {"at": "2026-11-03T06:00:00+00:00", "runs": 1},
    "a wrong type the response schema would refuse": corrupt(_in_check(worst_value="twelve")),
    "an id too long for the response schema": corrupt(_in_check(id="x" * 100)),
    "not an object": ["a", "list"],
}


@pytest.mark.parametrize("name", list(SHAPES_ON_THE_PAGE))
async def test_a_page_with_a_corrupt_stored_run_is_a_page_with_no_run(
    db: Db, asha: str, name: str, caplog: pytest.LogCaptureFixture
) -> None:
    slug = await drawn(asha)
    await store_raw(db, SHAPES_ON_THE_PAGE[name])
    with caplog.at_level("WARNING", logger="services.practice.design"):
        page = await design.read_page(asha, slug, now=TUESDAY)
    assert page["answer"]["live_run"] is None
    assert page["answer"]["reasoning"] == "Why." and page["answer"]["elements"] == drawing()
    # Logged, with ids and nothing the row held.
    (record,) = [r for r in caplog.records if r.name == "services.practice.design"]
    (answer,) = await answers_of(db)
    assert str(answer.id) in record.getMessage() and str(answer.user_id) in record.getMessage()
    for held in ("twelve", "xxxx", "'list'", "2026-11-03"):
        assert held not in caplog.text, held


async def test_a_stored_json_null_is_no_run_and_no_warning(
    db: Db, asha: str, caplog: pytest.LogCaptureFixture
) -> None:
    slug = await drawn(asha)
    await store_raw(db, JSON.NULL)
    with caplog.at_level("WARNING", logger="services.practice.design"):
        page = await design.read_page(asha, slug, now=TUESDAY)
    assert page["answer"]["live_run"] is None
    assert [r for r in caplog.records if r.name == "services.practice.design"] == []


async def test_a_good_stored_run_is_still_read_and_not_logged(
    db: Db, asha: str, caplog: pytest.LogCaptureFixture
) -> None:
    slug = await drawn(asha)
    await design.record_run(asha, slug, run_body(first_to_give_way=GIVES_WAY), TUESDAY)
    with caplog.at_level("WARNING", logger="services.practice.design"):
        page = await design.read_page(asha, slug, now=TUESDAY)
    assert page["answer"]["live_run"]["current"] is True
    assert [r for r in caplog.records if r.name == "services.practice.design"] == []


async def test_a_run_posted_over_a_corrupt_one_replaces_it(db: Db, asha: str) -> None:
    # The write stays as strict as ever, and it does not trust what is there: `runs` starts again.
    slug = await drawn(asha)
    await store_raw(db, ["junk"])
    result = await design.record_run(asha, slug, run_body(), TUESDAY)
    assert result["runs"] == 1
    page = await design.read_page(asha, slug, now=TUESDAY)
    assert page["answer"]["live_run"]["runs"] == 1


@pytest.mark.parametrize("name", list(SHAPES_ON_THE_PAGE))
async def test_the_route_answers_200_with_no_run_for_a_corrupt_stored_run(
    client: AsyncClient, db: Db, name: str
) -> None:
    slug = await saved(client)
    await store_raw(db, SHAPES_ON_THE_PAGE[name])
    response = await client.get(f"/api/v1/practice/design/{slug}")
    assert response.status_code == 200
    assert response.json()["answer"]["live_run"] is None
    # Feedback's page reads the same row and answers the same way.
    assert response.json()["answer"]["reasoning"] == "Why."


async def test_the_route_still_shows_a_good_stored_run(client: AsyncClient, db: Db) -> None:
    slug = await saved(client)
    posted = await client.post(
        f"/api/v1/practice/design/{slug}/run", json=run_body(first_to_give_way=GIVES_WAY)
    )
    assert posted.status_code == 200
    page = await client.get(f"/api/v1/practice/design/{slug}")
    assert page.status_code == 200 and page.json()["answer"]["live_run"] == posted.json()


# --------------------------------------------------------------------------------- the migration


@pytest.fixture(scope="module")
def migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("practice_migration_027", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(migration: ModuleType, step: str, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    statements: list[str] = []
    monkeypatch.setattr(
        migration.op, "execute", lambda sql: statements.append(" ".join(str(sql).split()))
    )
    getattr(migration, step)()
    return statements


def test_027_follows_026_and_is_the_only_one_that_does(migration: ModuleType) -> None:
    assert migration.revision == "027_practice_live_run"
    assert migration.down_revision == "026_job_boards"
    pointing = [
        path.name
        for path in VERSIONS.glob("*.py")
        if re.search(r'down_revision[^=]*=\s*"026_job_boards"', path.read_text(encoding="utf-8"))
    ]
    assert pointing == ["027_practice_live_run.py"]


def test_the_migrations_have_one_head_and_it_is_027() -> None:
    revisions: dict[str, str | None] = {}
    for path in VERSIONS.glob("*.py"):
        source = path.read_text(encoding="utf-8")
        revision = re.search(r'^revision(?:: str)? = ["\']([^"\']+)', source, re.M)
        down = re.search(r'^down_revision(?:: [^=]+)? = ["\']([^"\']+)', source, re.M)
        if revision:
            revisions[revision.group(1)] = down.group(1) if down else None
    assert set(revisions) - set(revisions.values()) == {"027_practice_live_run"}


def test_upgrade_adds_the_column_and_nothing_else(
    migration: ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert _run(migration, "upgrade", monkeypatch) == [
        "ALTER TABLE practice_design_answers ADD COLUMN IF NOT EXISTS live_run JSONB;"
    ]


def test_downgrade_removes_the_column(
    migration: ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert _run(migration, "downgrade", monkeypatch) == [
        "ALTER TABLE practice_design_answers DROP COLUMN IF EXISTS live_run;"
    ]


def test_the_model_column_is_the_migrations_jsonb_that_may_be_null() -> None:
    column = PracticeDesignAnswer.__table__.c.live_run
    assert column.nullable is True
    assert str(column.type.compile(dialect=PGDialect())) == "JSONB"  # type: ignore[no-untyped-call]
    assert column.server_default is None


def test_every_part_kind_the_python_twin_knows_is_one_the_page_draws() -> None:
    types = (ROOT / "frontend" / "lib" / "live" / "types.ts").read_text(encoding="utf-8")
    block = re.search(r"PART_KINDS\s*=\s*\[(.*?)\]\s*as const", types, re.S)
    assert block is not None
    assert set(re.findall(r"'([a-z_]+)'", block.group(1))) == set(LIVE_PART_KINDS)
