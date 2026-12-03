"""
tests/test_practice_live_summaries.py
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
The run summary the page posts, against the server that reads it (spec 9.2).

``toRunSummary`` (``frontend/lib/live/summary.ts``) and ``parse_run`` (``domain/practice_live.py``)
are two halves of one contract and are written in two languages. The TypeScript spec
``frontend/e2e/live-summary.rules.spec.ts`` runs each launch scenario against its reference and its
naive design, builds the summaries and holds them equal to ``frontend/e2e/live-run-summaries.json``.
This file gives every summary in that file to the server, through the request schema and then
``parse_run``, against the scenario the catalogue serves and a drawing that states the same design,
and requires it accepted and stored as it was posted. So a change on the page that the server would
refuse (a fraction in a field that counts, a total below its worst value, a missing ``null``, a part
that is not in the drawing) fails here, and a change on the server that the page does not meet fails
in the same place.

The designs are ``frontend/e2e/live-designs/<slug>.json``: a part list and its arrows, which
``scene_of`` writes as the Excalidraw elements the page saves (a rectangle that carries
``customData.tr``, the text bound to it, and an arrow bound at both ends).
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from api.schemas.practice_schemas import RunSummarySchema
from domain.practice_live import LiveRunError, parse_run, read_parts
from services.practice.design_catalogue import load_problems

ROOT = Path(__file__).resolve().parents[1]
SUMMARIES = ROOT / "frontend" / "e2e" / "live-run-summaries.json"
DESIGNS = ROOT / "frontend" / "e2e" / "live-designs"

Json = dict[str, Any]


def _document() -> Json:
    document: Json = json.loads(SUMMARIES.read_text(encoding="utf-8"))
    return document


def _runs() -> list[Json]:
    """The summaries of the engine's own runs: a reference and a naive design of each problem."""
    entries: list[Json] = _document()["summaries"]
    return entries


def _entries() -> list[Json]:
    """Every summary in the file: the runs, and the bent ones (the same runs with every number given
    as a fraction, as a messier engine might, which ``toRunSummary`` makes whole)."""
    return [
        {**entry, "set": which} for which in ("summaries", "bent") for entry in _document()[which]
    ]


def _ids() -> list[str]:
    return [f"{entry['set']}-{entry['slug']}-{entry['design']}" for entry in _entries()]


def scenario_of(slug: str) -> Json:
    """The scenario the server serves for a problem: the catalogue's own, already validated."""
    for problem in load_problems():
        if problem.slug == slug:
            assert problem.live is not None, f"{slug} carries no live block"
            return dict(problem.live)
    raise AssertionError(f"{slug} is not in the catalogue")


def design_of(slug: str, which: str) -> Json:
    fixture = json.loads((DESIGNS / f"{slug}.json").read_text(encoding="utf-8"))
    design: Json = fixture[which]
    return design


def scene_of(design: Json) -> list[Json]:
    """The elements a saved drawing of ``design`` holds: each part a rectangle with its settings in
    ``customData.tr`` and its name as the text bound to it, each call an arrow bound at both ends."""
    elements: list[Json] = []
    for part in design["parts"]:
        tr: Json = {"v": 1, "kind": part["kind"], "knobs": part["knobs"]}
        if "outside" in part:
            tr["outside"] = part["outside"]
        elements.append(
            {
                "id": part["id"],
                "type": "rectangle",
                "isDeleted": False,
                "customData": {"tr": tr},
                "boundElements": [{"id": f"{part['id']}-text", "type": "text"}],
            }
        )
        elements.append(
            {
                "id": f"{part['id']}-text",
                "type": "text",
                "isDeleted": False,
                "containerId": part["id"],
                "text": part["label"],
                "originalText": part["label"],
            }
        )
    for index, (caller, called) in enumerate(design["calls"]):
        elements.append(
            {
                "id": f"arrow-{index}",
                "type": "arrow",
                "isDeleted": False,
                "startBinding": {"elementId": caller, "focus": 0, "gap": 1},
                "endBinding": {"elementId": called, "focus": 0, "gap": 1},
            }
        )
    return elements


def posted(entry: Json) -> Json:
    """What the route hands the service: the body through the request schema, keyed by its names on
    the wire (``from``, not ``from_``)."""
    body: Json = RunSummarySchema.model_validate(entry["summary"]).model_dump(by_alias=True)
    return body


# ----------------------------------------------------------------------------------- the fixture


def test_the_fixture_has_a_reference_and_a_naive_run_of_each_launch_problem() -> None:
    entries = _runs()
    assert len(entries) >= 6
    slugs = {entry["slug"] for entry in entries}
    assert len(slugs) >= 3
    assert {(entry["slug"], entry["design"]) for entry in entries} == {
        (slug, which) for slug in slugs for which in ("reference", "naive")
    }
    # Every design that has a fixture file has its summaries, and the other way round.
    assert slugs == {path.stem for path in DESIGNS.glob("*.json")}
    # The bent runs are the naive designs', one for each problem.
    bent = _document()["bent"]
    assert {(entry["slug"], entry["design"]) for entry in bent} == {
        (slug, "naive") for slug in slugs
    }


def test_the_fixture_shows_the_server_each_kind_of_field() -> None:
    entries = _runs()
    checks = [check for entry in entries for check in entry["summary"]["checks"]]
    assert any(entry["summary"]["first_to_give_way"] is not None for entry in entries)
    assert any(entry["summary"]["first_to_give_way"] is None for entry in entries)
    assert any(not check["held"] for check in checks)
    assert any(check["of"] is not None for check in checks)
    assert any(check["from"] is not None for check in checks)
    assert any(check["worst_at"] is None for check in checks)


@pytest.mark.parametrize("entry", _entries(), ids=_ids())
def test_every_field_that_counts_is_a_whole_number_in_the_file(entry: Json) -> None:
    """``12`` and not ``12.0`` or ``12.5``: the server's fields are ``int``."""
    summary = entry["summary"]
    whole = [summary["scenario_version"], summary["cost_inr"]]
    if summary["first_to_give_way"] is not None:
        whole.append(summary["first_to_give_way"]["at"])
    for check in summary["checks"]:
        whole.extend(
            check[key] for key in ("worst_at", "from", "to", "of") if check[key] is not None
        )
    for value in whole:
        assert isinstance(value, int) and not isinstance(value, bool), value
    for check in summary["checks"]:
        assert set(check) == {"id", "held", "worst_at", "worst_value", "from", "to", "of"}
        assert isinstance(check["held"], bool)


# ----------------------------------------------------------------------------- the drawing it is run on


@pytest.mark.parametrize("entry", _entries(), ids=_ids())
def test_the_scene_states_the_design_it_was_made_from(entry: Json) -> None:
    """The scene is only worth testing against if the server reads the design back out of it."""
    design = design_of(entry["slug"], entry["design"])
    drawing = read_parts(scene_of(design), scenario_of(entry["slug"]))
    assert {part.id: (part.kind, part.label) for part in drawing.parts} == {
        part["id"]: (part["kind"], part["label"]) for part in design["parts"]
    }
    for part in drawing.parts:
        wanted = next(p for p in design["parts"] if p["id"] == part.id)
        assert part.knobs == wanted["knobs"]
        assert not part.changed, f"{part.id}: a setting of the fixture is out of its range"
        assert part.outside == wanted.get("outside")
    assert set(drawing.calls) == {(caller, called) for caller, called in design["calls"]}


# ----------------------------------------------------------------------------------- the server's side


@pytest.mark.parametrize("entry", _entries(), ids=_ids())
def test_the_server_accepts_what_the_page_posts(entry: Json) -> None:
    scenario = scenario_of(entry["slug"])
    design = design_of(entry["slug"], entry["design"])
    scene = scene_of(design)
    summary = entry["summary"]

    run = parse_run(posted(entry), scenario, scene)

    # Stored as it was posted: nothing was rounded, clamped or dropped on the way in.
    assert run["engine_version"] == summary["engine_version"]
    assert run["scenario_version"] == summary["scenario_version"] == scenario["version"]
    assert run["cost_inr"] == summary["cost_inr"]
    assert run["checks"] == summary["checks"]
    assert [check["id"] for check in run["checks"]] == [check["id"] for check in scenario["checks"]]
    way, stated = run["first_to_give_way"], summary["first_to_give_way"]
    if stated is None:
        assert way is None
    else:
        label = next(
            part["label"] for part in design["parts"] if part["id"] == stated["element_id"]
        )
        assert way == {**stated, "label": label}


def test_every_field_of_a_check_is_stated_even_when_it_is_null() -> None:
    """The check fields have no default on the server, so the page states every one, ``null`` included."""
    entry = _runs()[0]
    check = entry["summary"]["checks"][0]
    RunSummarySchema.model_validate(entry["summary"])
    for key in check:
        short = {k: v for k, v in check.items() if k != key}
        body = {**entry["summary"], "checks": [short]}
        with pytest.raises(ValidationError):
            RunSummarySchema.model_validate(body)


# ---------------------------------------------------------- and what it would be refused for, in words


def _case(slug: str, which: str) -> Json:
    return next(e for e in _entries() if e["slug"] == slug and e["design"] == which)


def test_a_fraction_where_the_server_counts_is_a_list_shaped_refusal_not_a_sentence() -> None:
    """What ``toRunSummary`` exists to prevent: the request schema's ``int`` fields say no in the
    framework's words, which the page cannot show a person."""
    entry = _case("lunch-rush-order-status", "naive")
    for place in ("cost_inr", "check:from", "check:of", "check:worst_at", "way:at"):
        summary: Json = copy.deepcopy(entry["summary"])
        if place == "cost_inr":
            summary["cost_inr"] += 0.5
        elif place == "way:at":
            summary["first_to_give_way"]["at"] += 0.5
        else:
            check = next(
                c for c in summary["checks"] if c["of"] is not None and c["from"] is not None
            )
            key = place.split(":")[1]
            check[key] += 0.5
        with pytest.raises(ValidationError):
            RunSummarySchema.model_validate(summary)


def test_the_server_refuses_in_words_what_the_schema_lets_through() -> None:
    entry = _case("lunch-rush-order-status", "naive")
    scenario = scenario_of("lunch-rush-order-status")
    scene = scene_of(design_of("lunch-rush-order-status", "naive"))

    def refused(change: Any) -> str:
        summary: Json = copy.deepcopy(entry["summary"])
        change(summary)
        body: Json = RunSummarySchema.model_validate(summary).model_dump(by_alias=True)
        with pytest.raises(LiveRunError) as caught:
            parse_run(body, scenario, scene)
        return str(caught.value)

    def smaller_total(summary: Json) -> None:
        check = next(c for c in summary["checks"] if c["of"] is not None and c["worst_value"] > 1)
        check["of"] = int(check["worst_value"]) - 1

    def no_such_part(summary: Json) -> None:
        summary["first_to_give_way"]["element_id"] = "not-a-part"

    def renamed_check(summary: Json) -> None:
        summary["checks"][0]["id"] = "renamed"

    def another_day(summary: Json) -> None:
        summary["scenario_version"] += 1

    def a_second_after_the_day(summary: Json) -> None:
        summary["checks"][1]["to"] = 86_400

    assert "smaller than its worst value" in refused(smaller_total)
    assert "not in your saved drawing" in refused(no_such_part)
    assert "does not have this problem's checks" in refused(renamed_check)
    assert "another version" in refused(another_day)
    assert "whole second of the day" in refused(a_second_after_the_day)


def test_a_part_that_gave_way_must_be_in_the_drawing_that_is_saved() -> None:
    """The page names a part by its element id; the server finds it in the drawing it holds, so a
    run of a drawing that was never saved (or a part since deleted) is refused with a sentence."""
    entry = _case("lunch-rush-order-status", "naive")
    scenario = scenario_of("lunch-rush-order-status")
    gave_way = entry["summary"]["first_to_give_way"]["element_id"]
    scene = scene_of(design_of("lunch-rush-order-status", "naive"))
    without = [e for e in scene if e["id"] != gave_way]
    with pytest.raises(LiveRunError, match="not in your saved drawing"):
        parse_run(posted(entry), scenario, without)
    deleted = [{**e, "isDeleted": True} if e["id"] == gave_way else e for e in scene]
    with pytest.raises(LiveRunError, match="not in your saved drawing"):
        parse_run(posted(entry), scenario, deleted)
