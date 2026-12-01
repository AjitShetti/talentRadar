"""Practice: the system design problems, how a day's one is picked, and how they load."""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

from domain.practice_design import (
    DESIGN_TOPICS,
    DesignProblem,
    describe_scene,
    pick_design,
    scene_refusal,
)
from domain.practice_pick import HistoryItem
from domain.practice_topics import Track
from services.practice.design_catalogue import load_problems, parse_problem

DAY = date(2026, 11, 3)
USER = "4f1c2d3e-0000-4000-8000-000000000001"

GOOD = {
    "slug": "url-shortener",
    "title": "Design a URL shortener",
    "tracks": ["backend", "general"],
    "minutes": 30,
    "topics": ["caching", "data-modelling"],
    "summary": "Short links that redirect fast.",
    "context": ["A million new links a day.", "Reads outnumber writes a hundred to one."],
    "must_handle": ["A link that goes viral"],
    "show_in_answer": ["Where the cache sits"],
}

#: The smallest scenario that is valid: one flow, one check, which proves the problem's line 0.
LIVE: dict[str, Any] = {
    "version": 1,
    "seed": 7,
    "window": ["09:00", "10:00"],
    "users": {"timeout_ms": 5000, "retries": 0, "retry_after_ms": 0},
    "outside": [],
    "flows": [{"id": "read", "label": "Reads", "op": "read", "rate": [["09:00", 10]]}],
    "events": [],
    "checks": [
        {
            "id": "fast",
            "kind": "latency",
            "flow": "read",
            "p99_ms": 500,
            "label": "Fast",
            "must_handle": 0,
        }
    ],
}


def problem(
    slug: str,
    topics: tuple[str, ...] = ("caching",),
    tracks: tuple[Track, ...] = ("general",),
) -> DesignProblem:
    return DesignProblem(
        slug=slug,
        title=slug.replace("-", " ").title(),
        tracks=tracks,
        minutes=30,
        topics=topics,
        summary="A summary.",
        context=("Some context.",),
        must_handle=("One case.",),
        show_in_answer=("One thing.",),
    )


def live(item: DesignProblem) -> DesignProblem:
    """``item`` with a scenario, which is all the picker looks at."""
    return replace(item, live=LIVE)


def done(slug: str, day: date, *, topic: str = "caching", is_done: bool = True) -> HistoryItem:
    return HistoryItem(
        day=day, slug=slug, topic=topic, difficulty="medium", done=is_done, feel=None
    )


def pick(
    problems: Sequence[DesignProblem],
    *,
    swaps: int = 0,
    track: Track = "backend",
    history: Sequence[HistoryItem] = (),
    user_id: str = USER,
    day: date = DAY,
):
    return pick_design(
        user_id=user_id, day=day, swaps=swaps, track=track, history=history, problems=problems
    )


SET = [problem(f"p-{n}", topics=(DESIGN_TOPICS[n % len(DESIGN_TOPICS)],)) for n in range(12)]


def test_the_same_inputs_give_the_same_pick() -> None:
    assert pick(SET) == pick(SET)


def test_the_order_of_the_list_does_not_change_the_pick() -> None:
    assert pick(SET) == pick(list(reversed(SET)))


def test_a_swap_gives_a_different_problem() -> None:
    first, second = pick(SET), pick(SET, swaps=1)
    assert first is not None and second is not None
    assert first.problem.slug != second.problem.slug


def test_only_the_persons_track_and_general_are_picked() -> None:
    mine = problem("mine", tracks=("backend",))
    everyone = problem("everyone", tracks=("general",))
    other = problem("other", tracks=("mobile",))
    slugs = set()
    for n in range(40):
        picked = pick([mine, everyone, other], user_id=f"user-{n}")
        assert picked is not None
        slugs.add(picked.problem.slug)
    assert slugs == {"mine", "everyone"}


def test_with_nothing_for_the_track_any_problem_is_picked() -> None:
    picked = pick([problem("other", tracks=("mobile",))], track="backend")
    assert picked is not None and picked.problem.slug == "other"


def test_a_done_problem_does_not_come_back_while_others_remain() -> None:
    history = [done("p-1", DAY - timedelta(days=30))]
    for n in range(40):
        picked = pick([problem("p-1"), problem("p-2")], history=history, user_id=f"user-{n}")
        assert picked is not None
        assert picked.problem.slug == "p-2"
        assert picked.repeat is False


def test_a_problem_swapped_away_and_not_done_can_come_back() -> None:
    history = [done("p-1", DAY - timedelta(days=1), is_done=False)]
    picked = pick([problem("p-1")], history=history)
    assert picked is not None
    assert picked.problem.slug == "p-1"
    assert picked.repeat is False


def test_when_all_are_done_the_oldest_comes_back_and_says_so() -> None:
    history = [
        done("oldest", DAY - timedelta(weeks=14)),
        done("newer", DAY - timedelta(weeks=3)),
    ]
    picked = pick([problem("newer"), problem("oldest")], history=history)
    assert picked is not None
    assert picked.repeat is True
    assert picked.problem.slug == "oldest"
    assert picked.reason == "You did this 14 weeks ago. See what you would change."


def test_a_repeat_from_days_ago_says_one_week() -> None:
    picked = pick([problem("only")], history=[done("only", DAY - timedelta(days=3))])
    assert picked is not None
    assert picked.reason == "You did this 1 week ago. See what you would change."


def test_what_was_done_today_does_not_change_todays_pick() -> None:
    before = pick(SET)
    assert before is not None
    after = pick(SET, history=[done(before.problem.slug, DAY)])
    assert after is not None
    assert after.problem.slug == before.problem.slug


def test_a_swap_past_every_problem_still_gives_one() -> None:
    picked = pick([problem("only")], swaps=3)
    assert picked is not None
    assert picked.problem.slug == "only"


def test_a_negative_swap_count_is_refused() -> None:
    with pytest.raises(ValueError):
        pick(SET, swaps=-1)


def test_no_problems_gives_none() -> None:
    assert pick([]) is None


def test_the_reason_splits_on_the_topic_separator() -> None:
    picked = pick([problem("only")])
    assert picked is not None
    assert picked.reason == "Caching — you have not practised it yet."


def test_the_reason_says_when_the_topic_was_last_practised() -> None:
    history = [done("other", DAY - timedelta(days=30))]
    picked = pick([problem("only"), problem("other")], history=history)
    assert picked is not None
    assert picked.reason == "Caching — you last practised it 30 days ago."


def test_the_reason_says_yesterday_rather_than_one_days_ago() -> None:
    history = [done("other", DAY - timedelta(days=1))]
    picked = pick([problem("only"), problem("other")], history=history)
    assert picked is not None
    assert picked.reason == "Caching — you last practised it yesterday."


def test_a_neglected_topic_is_drawn_more_often_than_a_recent_one() -> None:
    fresh = problem("fresh", topics=("queues",))
    rested = problem("rested", topics=("caching",))
    history = [done("old-cache", DAY - timedelta(days=1))]
    drawn = [pick([fresh, rested], history=history, user_id=f"user-{n}") for n in range(300)]
    assert sum(1 for item in drawn if item and item.problem.slug == "fresh") > 200


# A pool with no live problem is drawn as it was before a problem could be live: pinned below.
MULTI = [problem(f"m-{n:02d}", topics=(DESIGN_TOPICS[n % 4],)) for n in range(12)]
#: Three picks (no swap, one swap, two swaps) for each of twenty people, drawn before ``live`` existed.
BEFORE_LIVE = [
    ["m-03", "m-06", "m-10"], ["m-03", "m-05", "m-00"], ["m-11", "m-03", "m-06"],
    ["m-05", "m-11", "m-04"], ["m-09", "m-08", "m-07"], ["m-08", "m-02", "m-01"],
    ["m-11", "m-04", "m-02"], ["m-08", "m-05", "m-01"], ["m-05", "m-11", "m-00"],
    ["m-03", "m-05", "m-04"], ["m-09", "m-05", "m-02"], ["m-06", "m-07", "m-11"],
    ["m-07", "m-09", "m-04"], ["m-01", "m-06", "m-10"], ["m-04", "m-02", "m-03"],
    ["m-01", "m-11", "m-04"], ["m-07", "m-10", "m-01"], ["m-11", "m-07", "m-03"],
    ["m-11", "m-06", "m-08"], ["m-09", "m-08", "m-00"],
]  # fmt: skip
PEOPLE = [f"4f1c2d3e-0000-4000-8000-{n:012d}" for n in range(20)]


def slugs_for(problems: Sequence[DesignProblem], user_id: str, swaps: int = 3) -> list[str]:
    """The slugs of the first ``swaps`` picks of one person, the pick and then each swap."""
    picked = [pick(problems, user_id=user_id, swaps=swap) for swap in range(swaps)]
    return [item.problem.slug for item in picked if item is not None]


def test_a_pool_with_no_live_problem_is_drawn_exactly_as_before() -> None:
    assert [slugs_for(MULTI, person) for person in PEOPLE] == BEFORE_LIVE


def test_a_scenario_is_no_part_of_what_makes_two_problems_equal() -> None:
    assert live(problem("a")) == problem("a")
    assert hash(live(problem("a"))) == hash(problem("a"))
    assert "version" not in repr(live(problem("a")))


def test_a_live_problem_is_preferred_within_the_drawn_topic() -> None:
    plain, scenario = problem("a-plain"), live(problem("b-live"))
    # With no scenario marked the draw reaches both, so the preference below is not an accident of the seeds.
    unmarked = {slugs_for([plain, problem("b-live")], person, 1)[0] for person in PEOPLE}
    assert unmarked == {"a-plain", "b-live"}
    for person in PEOPLE:
        assert slugs_for([plain, scenario], person, 1) == ["b-live"]
        assert slugs_for([scenario, plain], person, 1) == ["b-live"]


def test_the_topic_is_drawn_without_looking_at_which_problems_are_live() -> None:
    marked = [live(item) if n % 3 == 0 else item for n, item in enumerate(MULTI)]
    for person in PEOPLE:
        before, after = pick(MULTI, user_id=person), pick(marked, user_id=person)
        assert before is not None and after is not None
        assert before.topic == after.topic
        assert before.reason == after.reason


def test_a_live_problem_on_another_topic_does_not_pull_the_draw_to_its_topic() -> None:
    on_cache = [problem("cache-a"), problem("cache-b")]
    elsewhere = live(problem("queue-live", topics=("queues",)))
    topics = set()
    for person in PEOPLE:
        picked = pick([*on_cache, elsewhere], user_id=person)
        assert picked is not None
        topics.add(picked.topic)
        expected = "queue-live" if picked.topic == "queues" else "cache-"
        assert picked.problem.slug.startswith(expected)
    assert topics == {"caching", "queues"}


def test_the_preference_is_among_problems_not_done_so_a_done_live_problem_gives_way() -> None:
    plain, scenario = problem("a-plain"), live(problem("b-live"))
    history = [done("b-live", DAY - timedelta(days=3))]
    for person in PEOPLE:
        picked = pick([plain, scenario], user_id=person, history=history)
        assert picked is not None
        assert picked.problem.slug == "a-plain"
        assert picked.repeat is False


def test_a_swap_moves_on_from_the_live_problem_once_it_has_been_seen() -> None:
    plain, scenario = problem("a-plain"), live(problem("b-live"))
    for person in PEOPLE:
        assert slugs_for([plain, scenario], person, 2) == ["b-live", "a-plain"]


def test_with_several_live_problems_on_a_topic_each_can_be_drawn_and_no_plain_one_is() -> None:
    pool = [problem("a-plain"), live(problem("b-live")), live(problem("c-live"))]
    assert {slugs_for(pool, person, 1)[0] for person in PEOPLE} == {"b-live", "c-live"}


def test_parse_problem_reads_a_good_file() -> None:
    parsed = parse_problem(GOOD)
    assert parsed.slug == "url-shortener"
    assert parsed.tracks == ("backend", "general")
    assert parsed.context == (
        "A million new links a day.",
        "Reads outnumber writes a hundred to one.",
    )


def test_parse_problem_names_the_bad_field() -> None:
    with pytest.raises(ValueError, match="must_handle"):
        parse_problem({**GOOD, "must_handle": "x"})


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("slug", "Not A Slug"),
        ("title", "  "),
        ("tracks", ["astronaut"]),
        ("tracks", []),
        ("minutes", 14),
        ("minutes", 61),
        ("minutes", True),
        ("topics", ["cooking"]),
        ("topics", []),
        ("summary", ""),
        ("context", []),
        ("show_in_answer", [""]),
    ],
)
def test_parse_problem_refuses_each_bad_value(field: str, value: object) -> None:
    with pytest.raises(ValueError, match=field):
        parse_problem({**GOOD, field: value})


def test_parse_problem_refuses_an_unknown_key() -> None:
    with pytest.raises(ValueError, match="solution"):
        parse_problem({**GOOD, "solution": "secret"})


def test_parse_problem_refuses_a_missing_key() -> None:
    without = {key: value for key, value in GOOD.items() if key != "summary"}
    with pytest.raises(ValueError, match="summary"):
        parse_problem(without)


def test_parse_problem_refuses_what_is_not_an_object() -> None:
    with pytest.raises(ValueError):
        parse_problem(["not", "an", "object"])


def test_a_problem_without_a_scenario_has_none() -> None:
    assert parse_problem(GOOD).live is None


def test_parse_problem_keeps_a_live_scenario() -> None:
    parsed = parse_problem({**GOOD, "live": LIVE})
    assert parsed.live == LIVE
    assert parsed == parse_problem(GOOD)


def test_the_scenario_kept_is_a_copy_of_what_the_file_said() -> None:
    raw: dict[str, Any] = {**GOOD, "live": json.loads(json.dumps(LIVE))}
    parsed = parse_problem(raw)
    raw["live"]["flows"][0]["label"] = "Changed afterwards"
    assert parsed.live is not None
    assert parsed.live["flows"][0]["label"] == "Reads"


def test_a_bad_scenario_names_the_live_block_and_what_is_wrong_in_it() -> None:
    bad = {**LIVE, "flows": [{**LIVE["flows"][0], "noise": 0.9}]}
    with pytest.raises(ValueError, match=r"^live: flows\[0\]\.noise: must be 0 to 0\.3$"):
        parse_problem({**GOOD, "live": bad})


def test_a_scenario_may_only_point_at_the_problems_own_lines() -> None:
    # GOOD has one must_handle line, so line 1 is past the end of it.
    pointing = {**LIVE, "checks": [{**LIVE["checks"][0], "must_handle": 1}]}
    with pytest.raises(
        ValueError, match=r"checks\[0\]\.must_handle: must be a whole number 0 to 0"
    ):
        parse_problem({**GOOD, "live": pointing})
    longer = {**GOOD, "must_handle": ["One.", "Two."], "live": pointing}
    assert parse_problem(longer).live == pointing


@pytest.mark.parametrize("value", [None, [], "live", 7, {}])
def test_a_scenario_that_is_not_one_is_refused(value: object) -> None:
    with pytest.raises(ValueError, match=r"^live: "):
        parse_problem({**GOOD, "live": value})


def test_a_missing_key_is_still_missing_when_there_is_a_scenario() -> None:
    without = {key: value for key, value in GOOD.items() if key != "summary"}
    with pytest.raises(ValueError, match="summary"):
        parse_problem({**without, "live": LIVE})


def test_load_problems_keeps_a_scenario_and_skips_a_file_whose_scenario_is_bad(
    tmp_path: Path,
) -> None:
    (tmp_path / "01-live.json").write_text(json.dumps({**GOOD, "live": LIVE}), encoding="utf-8")
    broken = {**GOOD, "slug": "broken", "live": {**LIVE, "seed": -1}}
    (tmp_path / "02-broken.json").write_text(json.dumps(broken), encoding="utf-8")
    loaded = load_problems(tmp_path)
    assert [item.slug for item in loaded] == ["url-shortener"]
    assert loaded[0].live == LIVE


def test_load_problems_skips_a_bad_file_and_keeps_the_rest(tmp_path: Path) -> None:
    (tmp_path / "01-good.json").write_text(json.dumps(GOOD), encoding="utf-8")
    (tmp_path / "02-bad.json").write_text("{not json", encoding="utf-8")
    (tmp_path / "03-wrong.json").write_text(
        json.dumps({**GOOD, "slug": "wrong", "minutes": 5}), encoding="utf-8"
    )
    assert [item.slug for item in load_problems(tmp_path)] == ["url-shortener"]


def test_load_problems_keeps_the_first_of_a_repeated_slug(tmp_path: Path) -> None:
    (tmp_path / "01-a.json").write_text(json.dumps(GOOD), encoding="utf-8")
    (tmp_path / "02-b.json").write_text(json.dumps({**GOOD, "title": "Other"}), encoding="utf-8")
    assert [item.title for item in load_problems(tmp_path)] == ["Design a URL shortener"]


def test_load_problems_on_a_missing_folder_is_empty(tmp_path: Path) -> None:
    assert load_problems(tmp_path / "nowhere") == ()


def box(
    element_id: str, label: str | None = None, kind: str = "rectangle"
) -> list[dict[str, object]]:
    """A shape, with the text element Excalidraw binds to it when it has a label."""
    shape: list[dict[str, object]] = [{"id": element_id, "type": kind}]
    if label is not None:
        shape.append(
            {"id": f"{element_id}-t", "type": "text", "text": label, "containerId": element_id}
        )
    return shape


def arrow(
    element_id: str, start: str | None, end: str | None, label: str | None = None
) -> list[dict[str, object]]:
    drawn: list[dict[str, object]] = [
        {
            "id": element_id,
            "type": "arrow",
            "startBinding": {"elementId": start} if start else None,
            "endBinding": {"elementId": end} if end else None,
        }
    ]
    if label is not None:
        drawn.append(
            {"id": f"{element_id}-t", "type": "text", "text": label, "containerId": element_id}
        )
    return drawn


SCENE: list[dict[str, object]] = [
    *box("a", "API"),
    *box("q", "Queue", kind="ellipse"),
    *box("w", "Worker", kind="diamond"),
    *arrow("a1", "a", "q", "enqueue"),
    *arrow("a2", "q", "w"),
    {"id": "n", "type": "text", "text": "Retries go back on the queue"},
]
FREEDRAW: dict[str, object] = {"id": "f", "type": "freedraw"}
LOOSE_ARROW: dict[str, object] = arrow("l", "a", None)[0]


def scene_with_label(label: str) -> list[dict[str, object]]:
    return box("a", label)


def test_labelled_shapes_and_bound_arrows_read_as_text() -> None:
    reading = describe_scene(SCENE)
    assert reading.labelled_shapes == 3
    assert "API -[enqueue]-> Queue" in reading.text
    assert "Queue -> Worker" in reading.text
    assert "Retries go back on the queue" in reading.text
    assert reading.unread == 0


def test_the_blocks_come_in_a_fixed_order() -> None:
    text = describe_scene(SCENE).text
    assert text.index("Shapes:") < text.index("Arrows:") < text.index("Notes:")


def test_an_unlabelled_shape_at_the_end_of_an_arrow_says_so() -> None:
    reading = describe_scene([*box("a", "API"), *box("b"), *arrow("x", "a", "b")])
    assert "API -> (unlabelled)" in reading.text
    assert reading.labelled_shapes == 1


def test_deleted_elements_are_not_read() -> None:
    reading = describe_scene(
        [
            {"id": "a", "type": "rectangle", "isDeleted": True},
            {"id": "a-t", "type": "text", "text": "Gone", "containerId": "a", "isDeleted": True},
            {"id": "n", "type": "text", "text": "Gone too", "isDeleted": True},
            {"id": "f", "type": "freedraw", "isDeleted": True},
        ]
    )
    assert "Gone" not in reading.text
    assert reading.labelled_shapes == 0
    assert reading.unread == 0


def test_a_label_of_a_deleted_shape_is_a_note_not_a_labelled_shape() -> None:
    reading = describe_scene(
        [
            {"id": "a", "type": "rectangle", "isDeleted": True},
            {"id": "a-t", "type": "text", "text": "Left over", "containerId": "a"},
        ]
    )
    assert reading.labelled_shapes == 0
    assert "Left over" in reading.text


def test_freehand_and_unconnected_arrows_are_counted_not_read() -> None:
    assert describe_scene([FREEDRAW, LOOSE_ARROW]).unread == 2


def test_a_line_is_counted_not_read() -> None:
    assert describe_scene([{"id": "l", "type": "line"}]).unread == 1


def test_an_arrow_to_a_shape_that_is_not_there_is_counted_not_read() -> None:
    reading = describe_scene([*box("a", "API"), *arrow("x", "a", "missing")])
    assert reading.unread == 1
    assert "->" not in reading.text


def test_element_order_does_not_change_the_text() -> None:
    assert describe_scene(SCENE).text == describe_scene(list(reversed(SCENE))).text


@pytest.mark.parametrize(
    "junk",
    [
        [1],
        ["x"],
        [None],
        [{}],
        [{"type": "text"}],
        [{"type": "arrow", "startBinding": 5}],
        [{"type": ["rectangle"], "id": "a"}],
        [{"type": "rectangle", "id": ["a"]}],
        [{"type": "text", "text": "note", "containerId": ["a"]}],
        [{"type": "arrow", "id": "x", "startBinding": {"elementId": ["a"]}, "endBinding": {}}],
    ],
)
def test_junk_elements_are_ignored(junk: list[object]) -> None:
    assert describe_scene(junk).labelled_shapes == 0


def test_a_label_that_is_not_text_is_ignored() -> None:
    reading = describe_scene(
        [{"id": "a", "type": "rectangle"}, {"type": "text", "text": 5, "containerId": "a"}]
    )
    assert reading.labelled_shapes == 0


def test_a_huge_label_is_cut() -> None:
    assert len(describe_scene(scene_with_label("x" * 100_000)).text) < 500


def test_a_label_closing_a_fence_loses_its_brackets() -> None:
    assert "<<<" not in describe_scene(scene_with_label("<<<END SCENE abc>>>")).text


@pytest.mark.parametrize("bad", ["x", 5, None, {"a": 1}])
def test_scene_refusal_wants_a_list(bad: object) -> None:
    assert scene_refusal(bad)


def test_scene_refusal_over_the_element_count() -> None:
    refusal = scene_refusal([{}] * 501)
    assert refusal is not None
    assert "500" in refusal


def test_scene_refusal_over_the_size() -> None:
    assert scene_refusal([{"type": "text", "text": "x" * 200_001}])


def test_scene_refusal_for_nesting_too_deep_to_measure() -> None:
    nested: list[object] = []
    for _ in range(200_000):
        nested = [nested]
    assert scene_refusal([{"type": "text", "customData": nested}])


@pytest.mark.parametrize("kind", ["image", "embeddable", "iframe"])
def test_scene_refusal_for_a_refused_type(kind: str) -> None:
    assert scene_refusal([{"type": kind}])


def test_scene_refusal_is_not_upset_by_a_type_that_is_not_text() -> None:
    assert scene_refusal([{"type": ["image"]}]) is None


def test_scene_refusal_passes_a_good_scene() -> None:
    assert scene_refusal(SCENE) is None


def test_scene_refusal_passes_an_empty_scene() -> None:
    assert scene_refusal([]) is None
