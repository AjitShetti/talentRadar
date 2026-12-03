"""
domain/practice_live.py
~~~~~~~~~~~~~~~~~~~~~~~
The Live day scenario a system design problem may carry, checked before the problem is served
(design: ``docs/superpowers/specs/2026-12-01-live-day-design.md``, section 7).

This is the Python twin of ``frontend/lib/live/scenario.ts`` (``validateScenario``). The page checks
a scenario before it runs it, this module checks it when the catalogue loads, and the two must say
the same thing: the same ranges, the same first problem found, the same words. A scenario is
refused with ``"<path>: <problem>"`` (``"flows[1].noise: must be 0 to 0.3"``), where the problem is
the first one met, reading keys in the order the readers below list them and, in each object,
unknown keys first in sorted order.

``frontend/e2e/live-scenario-cases.json`` is what keeps them twins: ``tests/test_practice_live.py``
and ``frontend/e2e/live-scenario.rules.spec.ts`` each give every case in it to their validator and
compare the answer with the same string. Where JavaScript and Python differ, this module follows
JavaScript, and each place is named where it happens:

* a number is a number, never a ``bool``, and a float with nothing after the point is a whole number;
* a pattern uses ``[0-9]`` (not ``\\d``, which matches every script's digits) and ``fullmatch``
  (not ``$``, which Python lets match before a final newline);
* "blank" is what ``String.prototype.trim()`` removes (:data:`JS_WHITESPACE`), not what ``str.strip()``
  removes, and a label's length is counted in code points;
* keys are sorted by UTF-16 code unit, as ``Array.prototype.sort`` does.

The second half of the module is what the server needs of a drawing and a run (spec 9.1 and 9.2):

* ``clamp_knobs`` and ``read_parts`` are Python copies of ``clampKnobs`` in
  ``frontend/lib/live/parts.ts`` and of the part reading in ``readDesign`` (``design.ts``). The
  stored label of the part that gave way and the hash of a drawing's parts both come from them, and
  a drawing is anything anyone can edit, so every value is read, never trusted. They are kept alike
  by ``frontend/e2e/live-design-cases.json``, which ``tests/test_practice_live_run.py`` and
  ``frontend/e2e/live-design-cases.rules.spec.ts`` both read. Reading a drawing here needs no
  scenario, so it keeps every part (a second Users part, an outside service the problem lacks) that
  the page would leave out. Changing such a part makes a stored run read as an earlier one though
  the engine would have run the same; the other way round, an earlier run read as the current one,
  cannot happen.
* ``parts_hash`` says whether two drawings are the same design.
* ``parse_run`` checks a posted summary, and ``live_run_view`` is the stored run as the page gets it.

Pure rules: no I/O, no clock, no model.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, NamedTuple, NoReturn, TypeGuard

from domain.practice_judge import clean_line

#: Every kind of part, in the order the messages and the readers list them (``PART_KINDS`` in
#: ``frontend/lib/live/types.ts``).
_PART_KIND_ORDER: tuple[str, ...] = (
    "users",
    "outside",
    "load_balancer",
    "rate_limiter",
    "cdn",
    "service",
    "cache",
    "database",
    "replica",
    "queue",
    "worker",
)
LIVE_PART_KINDS: frozenset[str] = frozenset(_PART_KIND_ORDER)

#: What ``String.prototype.trim()`` strips: tab, line feed, vertical tab, form feed, carriage return,
#: space, no-break space, the Unicode space separators, the line and paragraph separators and the
#: byte order mark. Python's ``str.strip()`` also strips U+001C to U+001F and U+0085, and not U+FEFF.
JS_WHITESPACE = "".join(
    chr(code)
    for code in (
        0x0009, 0x000A, 0x000B, 0x000C, 0x000D, 0x0020, 0x00A0, 0x1680,
        0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
        0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF,
    )
)  # fmt: skip

_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,39}")
_CLOCK = re.compile(r"([01][0-9]|2[0-3]):([0-5][0-9])")

_TOP_KEYS = (
    "cache_warmup_s",
    "checks",
    "events",
    "flows",
    "outside",
    "seed",
    "users",
    "version",
    "window",
)
_USERS_KEYS = ("retries", "retry_after_ms", "timeout_ms")
_OUTSIDE_KEYS = ("capacity", "id", "label", "latency_ms", "takes")
_FLOW_KEYS = (
    "abuse",
    "cacheable",
    "callers",
    "effect",
    "fresh_within_s",
    "hit_by_gb",
    "id",
    "label",
    "must_store",
    "noise",
    "op",
    "rate",
    "repeat_share",
    "work",
)
_EVENT_KEYS = ("at", "factor", "flow", "for_s", "id", "kind", "label", "outside", "target")
_CHECK_KEYS = (
    "during",
    "flow",
    "id",
    "inr",
    "kind",
    "label",
    "max_share",
    "must_handle",
    "of_window",
    "p99_ms",
    "within_s",
)

_EVENT_KINDS = (
    "spike",
    "kill",
    "db_down",
    "slow",
    "cache_flush",
    "queue_down",
    "outside_down",
    "abuse",
)
_CHECK_KINDS = ("latency", "errors", "stored", "duplicates", "fresh", "delay", "budget")

#: The fields an event of each kind cannot do without, in the order they are reported. A field a kind
#: does not need is accepted, as the TypeScript twin accepts it.
_EVENT_NEEDS: dict[str, tuple[str, ...]] = {
    "spike": ("flow", "factor"),
    "kill": ("target",),
    "db_down": (),
    "slow": ("factor", "target"),
    "cache_flush": (),
    "queue_down": (),
    "outside_down": ("outside",),
    "abuse": ("flow",),
}

#: The fields a check of each kind cannot do without, in the order they are reported.
_CHECK_NEEDS: dict[str, tuple[str, ...]] = {
    "latency": ("flow", "p99_ms"),
    "errors": ("flow", "max_share"),
    "stored": ("flow",),
    "duplicates": ("flow",),
    "fresh": ("flow", "max_share"),
    "delay": ("flow", "within_s"),
    "budget": ("inr",),
}

_Reader = Callable[[str, object], Any]
_MISSING: Any = object()


class LiveScenarioError(ValueError):
    """A scenario that cannot run. The message is ``"<path>: <problem>"``, the twin's own words."""


@dataclass
class _Context:
    """What the list readers need to know about the scenario read so far."""

    #: The window, in seconds of the day.
    start: int
    end: int
    #: How many ``must_handle`` lines the problem has.
    must_handle_count: int
    outside_ids: set[str] = field(default_factory=set)
    flow_ids: set[str] = field(default_factory=set)
    event_ids: set[str] = field(default_factory=set)
    check_ids: set[str] = field(default_factory=set)


# ------------------------------------------------------------------------------------ plumbing


def _reject(path: str, problem: str) -> NoReturn:
    raise LiveScenarioError(f"{path}: {problem}")


def _at(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def _plain(number: float) -> str:
    """A bound as JavaScript prints it: ``1000000``, not ``1000000.0``."""
    return str(int(number)) if float(number).is_integer() else repr(number)


def _utf16_order(key: object) -> bytes:
    """A sort key that orders text by UTF-16 code unit, as JavaScript's default sort does."""
    return str(key).encode("utf-16-be", "surrogatepass")


def _as_object(path: str, value: object) -> dict[Any, Any]:
    if not isinstance(value, dict):
        _reject(path, "must be an object")
    return value


def _only_keys(path: str, obj: dict[Any, Any], allowed: Collection[str]) -> None:
    """Refuses the first key, in sorted order, that ``allowed`` does not list."""
    for key in sorted(obj, key=_utf16_order):
        if key not in allowed:
            _reject(_at(path, str(key)), "unknown key")


def _mandatory(path: str, obj: dict[Any, Any], key: str, read: _Reader) -> Any:
    value = obj.get(key, _MISSING)
    if value is _MISSING:
        _reject(_at(path, key), "required")
    return read(_at(path, key), value)


def _optional(path: str, obj: dict[Any, Any], key: str, read: _Reader) -> Any:
    """The value read, or ``None`` when the object does not state the key (``null`` is stated)."""
    value = obj.get(key, _MISSING)
    return None if value is _MISSING else read(_at(path, key), value)


def _put(target: dict[str, Any], key: str, value: Any) -> None:
    """Sets an optional field only when it was stated, so a result never carries an empty key."""
    if value is not None:
        target[key] = value


def _list(path: str, value: object, least: int = 0) -> list[Any]:
    if not isinstance(value, list):
        _reject(path, "must be a list")
    if len(value) < least:
        _reject(path, "must be a list with at least one item")
    return value


# ------------------------------------------------------------------------------------- readers


def _is_number(value: object) -> TypeGuard[int | float]:
    """A finite JSON number. ``True`` is not one, though Python counts it an ``int``."""
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True  # any size: never converted to a float, which could overflow
    return isinstance(value, float) and math.isfinite(value)


def _is_whole(value: object) -> TypeGuard[int | float]:
    """A finite number with nothing after the point: ``10.0`` counts, as ``Number.isInteger`` does."""
    if not _is_number(value):
        return False
    return isinstance(value, int) or value.is_integer()


def _num(low: float, high: float) -> _Reader:
    """A number from ``low`` to ``high``."""
    message = f"must be {_plain(low)} to {_plain(high)}"

    def read(path: str, value: object) -> Any:
        if not _is_number(value) or value < low or value > high:
            _reject(path, message)
        return value

    return read


def _whole(low: int, high: int) -> _Reader:
    """A whole number from ``low`` to ``high``."""
    message = f"must be a whole number {low} to {high}"

    def read(path: str, value: object) -> Any:
        if not _is_whole(value) or value < low or value > high:
            _reject(path, message)
        return value

    return read


def _read_bool(path: str, value: object) -> bool:
    if not isinstance(value, bool):  # not `in (True, False)`: 1 == True
        _reject(path, "must be true or false")
    return value


def _one_of(options: Sequence[str]) -> _Reader:
    message = f"must be one of {', '.join(options)}"

    def read(path: str, value: object) -> Any:
        if not isinstance(value, str) or value not in options:
            _reject(path, message)
        return value

    return read


def _read_id(path: str, value: object) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        _reject(path, "must be 1 to 40 characters: a-z, 0-9, - or _")
    return value


def _read_label(path: str, value: object) -> str:
    if not isinstance(value, str) or not value.strip(JS_WHITESPACE) or len(value) > 120:
        _reject(path, "must be 1 to 120 characters")
    return value


def _parse_clock(text: str) -> int | None:
    """Seconds of the day for ``"HH:MM"`` (two digits each, 00:00 to 23:59), or ``None``."""
    match = _CLOCK.fullmatch(text)
    return int(match[1]) * 3600 + int(match[2]) * 60 if match else None


def _clock_seconds(path: str, value: object) -> int:
    seconds = _parse_clock(value) if isinstance(value, str) else None
    if seconds is None:
        _reject(path, "must be a time like 12:30")
    return seconds


def _claim(seen: set[str], path: str, identifier: str) -> None:
    """A name already given to something else in the same list is refused."""
    if identifier in seen:
        _reject(_at(path, "id"), "already used")
    seen.add(identifier)


def _ref_to(known: set[str], what: str) -> _Reader:
    """A reference to an id in one of the scenario's lists."""
    message = f"must be the id of {what}"

    def read(path: str, value: object) -> Any:
        if not isinstance(value, str) or value not in known:
            _reject(path, message)
        return value

    return read


def _inside_window(ctx: _Context, path: str, seconds: int) -> None:
    if seconds < ctx.start or seconds > ctx.end:
        _reject(path, "must be inside the window")


# ------------------------------------------------------------------------------- the scenario


def _read_window(path: str, value: object) -> tuple[int, int, list[str]]:
    if not isinstance(value, list) or len(value) != 2:
        _reject(path, "must be [start, end] as HH:MM")
    start = _clock_seconds(f"{path}[0]", value[0])
    end = _clock_seconds(f"{path}[1]", value[1])
    if end <= start:
        _reject(f"{path}[1]", "must be after the start")
    return start, end, [value[0], value[1]]


def _read_users(path: str, value: object) -> dict[str, Any]:
    obj = _as_object(path, value)
    _only_keys(path, obj, _USERS_KEYS)
    return {
        "timeout_ms": _mandatory(path, obj, "timeout_ms", _whole(100, 60000)),
        "retries": _mandatory(path, obj, "retries", _whole(0, 5)),
        "retry_after_ms": _mandatory(path, obj, "retry_after_ms", _whole(0, 60000)),
    }


def _read_takes(path: str, value: object) -> list[str]:
    read = _one_of(("reads", "writes"))
    return [read(f"{path}[{i}]", item) for i, item in enumerate(_list(path, value, 1))]


def _read_outside(path: str, value: object, ctx: _Context) -> dict[str, Any]:
    obj = _as_object(path, value)
    _only_keys(path, obj, _OUTSIDE_KEYS)
    identifier = _mandatory(path, obj, "id", _read_id)
    _claim(ctx.outside_ids, path, identifier)
    label = _mandatory(path, obj, "label", _read_label)
    takes = _mandatory(path, obj, "takes", _read_takes)
    capacity = _mandatory(path, obj, "capacity", _num(1, 1000000))
    latency_ms = _mandatory(path, obj, "latency_ms", _num(1, 60000))
    return {
        "id": identifier,
        "label": label,
        "takes": takes,
        "capacity": capacity,
        "latency_ms": latency_ms,
    }


def _read_rate(ctx: _Context) -> _Reader:
    """``[time, number]`` points: a time inside the window, later than the point before it."""
    level = _num(0, 1000000)

    def read(path: str, value: object) -> Any:
        points: list[list[Any]] = []
        before = -1
        for i, pair in enumerate(_list(path, value, 1)):
            here = f"{path}[{i}]"
            if not isinstance(pair, list) or len(pair) != 2:
                _reject(here, "must be [time, number]")
            seconds = _clock_seconds(f"{here}[0]", pair[0])
            _inside_window(ctx, f"{here}[0]", seconds)
            if seconds <= before:
                _reject(f"{here}[0]", "must be later than the point before")
            before = seconds
            points.append([pair[0], level(f"{here}[1]", pair[1])])
        return points

    return read


def _read_hit_by_gb(path: str, value: object) -> list[list[Any]]:
    """``[GB, hit rate]`` points, in cache-size order."""
    size = _num(0.1, 1024)
    share = _num(0, 1)
    points: list[list[Any]] = []
    for i, pair in enumerate(_list(path, value, 1)):
        here = f"{path}[{i}]"
        if not isinstance(pair, list) or len(pair) != 2:
            _reject(here, "must be [GB, share]")
        gb = size(f"{here}[0]", pair[0])
        if i > 0 and gb <= points[i - 1][0]:
            _reject(f"{here}[0]", "must be larger than the point before")
        points.append([gb, share(f"{here}[1]", pair[1])])
    return points


def _read_work(path: str, value: object) -> dict[str, Any]:
    obj = _as_object(path, value)
    _only_keys(path, obj, _PART_KIND_ORDER)
    work: dict[str, Any] = {}
    for kind in _PART_KIND_ORDER:
        _put(work, kind, _optional(path, obj, kind, _num(1, 10000)))
    return work


def _read_flow(path: str, value: object, ctx: _Context) -> dict[str, Any]:
    obj = _as_object(path, value)
    _only_keys(path, obj, _FLOW_KEYS)
    identifier = _mandatory(path, obj, "id", _read_id)
    _claim(ctx.flow_ids, path, identifier)
    label = _mandatory(path, obj, "label", _read_label)
    op = _mandatory(path, obj, "op", _one_of(("read", "write")))
    cacheable = _optional(path, obj, "cacheable", _read_bool)
    rate = _mandatory(path, obj, "rate", _read_rate(ctx))
    noise = _optional(path, obj, "noise", _num(0, 0.3))
    hit_by_gb = _optional(path, obj, "hit_by_gb", _read_hit_by_gb)
    fresh_within = _optional(path, obj, "fresh_within_s", _whole(0, 86400))
    must_store = _optional(path, obj, "must_store", _read_bool)
    effect = _optional(path, obj, "effect", _one_of(("money",)))
    repeat_share = _optional(path, obj, "repeat_share", _num(0, 0.5))
    callers = _optional(path, obj, "callers", _whole(1, 1000000))
    abuse = _optional(path, obj, "abuse", _read_bool)
    work = _optional(path, obj, "work", _read_work)
    flow: dict[str, Any] = {"id": identifier, "label": label, "op": op, "rate": rate}
    _put(flow, "cacheable", cacheable)
    _put(flow, "noise", noise)
    _put(flow, "hit_by_gb", hit_by_gb)
    _put(flow, "fresh_within_s", fresh_within)
    _put(flow, "must_store", must_store)
    _put(flow, "effect", effect)
    _put(flow, "repeat_share", repeat_share)
    _put(flow, "callers", callers)
    _put(flow, "abuse", abuse)
    _put(flow, "work", work)
    return flow


def _read_when(ctx: _Context) -> _Reader:
    def read(path: str, value: object) -> Any:
        _inside_window(ctx, path, _clock_seconds(path, value))
        return value

    return read


def _read_event(path: str, value: object, ctx: _Context) -> dict[str, Any]:
    obj = _as_object(path, value)
    _only_keys(path, obj, _EVENT_KEYS)
    identifier = _mandatory(path, obj, "id", _read_id)
    _claim(ctx.event_ids, path, identifier)
    when = _mandatory(path, obj, "at", _read_when(ctx))
    kind = _mandatory(path, obj, "kind", _one_of(_EVENT_KINDS))
    for_s = _mandatory(path, obj, "for_s", _whole(1, 86400))
    label = _mandatory(path, obj, "label", _read_label)
    flow = _optional(path, obj, "flow", _ref_to(ctx.flow_ids, "a flow"))
    factor = _optional(path, obj, "factor", _num(0.1, 100))
    target = _optional(path, obj, "target", _one_of(_PART_KIND_ORDER))
    outside = _optional(path, obj, "outside", _ref_to(ctx.outside_ids, "an outside service"))
    for need in _EVENT_NEEDS[kind]:
        if need not in obj:
            _reject(_at(path, need), f"required for {kind}")
    event: dict[str, Any] = {
        "id": identifier,
        "at": when,
        "kind": kind,
        "for_s": for_s,
        "label": label,
    }
    _put(event, "flow", flow)
    _put(event, "factor", factor)
    _put(event, "target", target)
    _put(event, "outside", outside)
    return event


def _read_check(path: str, value: object, ctx: _Context) -> dict[str, Any]:
    obj = _as_object(path, value)
    _only_keys(path, obj, _CHECK_KEYS)
    identifier = _mandatory(path, obj, "id", _read_id)
    _claim(ctx.check_ids, path, identifier)
    kind = _mandatory(path, obj, "kind", _one_of(_CHECK_KINDS))
    label = _mandatory(path, obj, "label", _read_label)
    flow = _optional(path, obj, "flow", _ref_to(ctx.flow_ids, "a flow"))
    during = _optional(path, obj, "during", _ref_to(ctx.event_ids, "an event"))

    def read_line(here: str, line: object) -> Any:
        if not ctx.must_handle_count >= 1:
            _reject(here, "the problem has no requirement lines")
        return _whole(0, ctx.must_handle_count - 1)(here, line)

    must_handle = _optional(path, obj, "must_handle", read_line)
    p99_ms = _optional(path, obj, "p99_ms", _num(1, 600000))
    max_share = _optional(path, obj, "max_share", _num(0, 1))
    within_s = _optional(path, obj, "within_s", _whole(1, 86400))
    of_window = _optional(path, obj, "of_window", _num(0, 1))
    inr = _optional(path, obj, "inr", _whole(1, 100000000))
    for need in _CHECK_NEEDS[kind]:
        if need not in obj:
            _reject(_at(path, need), f"required for {kind}")
    check: dict[str, Any] = {"id": identifier, "kind": kind, "label": label}
    _put(check, "flow", flow)
    _put(check, "during", during)
    _put(check, "must_handle", must_handle)
    _put(check, "p99_ms", p99_ms)
    _put(check, "max_share", max_share)
    _put(check, "within_s", within_s)
    _put(check, "of_window", of_window)
    _put(check, "inr", inr)
    return check


def _read_each(
    read_item: Callable[[str, object, _Context], dict[str, Any]], ctx: _Context, least: int
) -> _Reader:
    def read(path: str, value: object) -> Any:
        return [
            read_item(f"{path}[{i}]", item, ctx) for i, item in enumerate(_list(path, value, least))
        ]

    return read


def parse_live(raw: object, must_handle_count: int) -> dict[str, Any]:
    """A scenario, checked and rebuilt from the fields it states, or ``ValueError`` naming the first
    problem as ``"<path>: <problem>"``.

    ``must_handle_count`` is how many ``must_handle`` lines the problem has: a check may point at none
    of them or at one of them. The result shares nothing with ``raw``, adds no defaults and leaves
    out what the scenario did not state.
    """
    root = _as_object("scenario", raw)
    _only_keys("", root, _TOP_KEYS)
    version = _mandatory("", root, "version", _whole(1, 1000))
    seed = _mandatory("", root, "seed", _whole(0, 4294967295))
    start, end, clocks = _mandatory("", root, "window", _read_window)
    users = _mandatory("", root, "users", _read_users)
    warmup = _optional("", root, "cache_warmup_s", _whole(60, 3600))

    ctx = _Context(start=start, end=end, must_handle_count=must_handle_count)
    outside = _mandatory("", root, "outside", _read_each(_read_outside, ctx, 0))
    flows = _mandatory("", root, "flows", _read_each(_read_flow, ctx, 1))
    events = _mandatory("", root, "events", _read_each(_read_event, ctx, 0))
    checks = _mandatory("", root, "checks", _read_each(_read_check, ctx, 1))

    scenario: dict[str, Any] = {
        "version": version,
        "seed": seed,
        "window": clocks,
        "users": users,
        "outside": outside,
        "flows": flows,
        "events": events,
        "checks": checks,
    }
    _put(scenario, "cache_warmup_s", warmup)
    return scenario


# =========================================================================== parts and settings

#: The engine versions the server accepts a run from (``ENGINE_VERSION`` in ``frontend/lib/live``).
ENGINE_VERSIONS: frozenset[str] = frozenset({"1"})

#: What a part is called when nobody named it (``PART_LABEL`` in ``frontend/lib/live/parts.ts``).
PART_LABEL: dict[str, str] = {
    "users": "Users",
    "outside": "Outside service",
    "load_balancer": "Load balancer",
    "rate_limiter": "Rate limiter",
    "cdn": "CDN",
    "service": "Service",
    "cache": "Cache",
    "database": "Database",
    "replica": "Read replica",
    "queue": "Queue",
    "worker": "Worker",
}

#: "The key was not stated", as against stated as ``null``: ``clampKnobs`` treats them differently.
ABSENT: Any = object()


@dataclass(frozen=True)
class KnobSpec:
    """One setting of a part: ``KnobSpec`` in ``frontend/lib/live/parts.ts``."""

    key: str
    type: Literal["int", "bool", "size"]
    default: int | bool | str | None
    low: int | None = None
    high: int | None = None
    #: An int setting that may also be ``null`` (autoscale off).
    nullable: bool = False
    #: Another setting this one may not go below: autoscale up to is at least the instances.
    min_from: str | None = None


_INSTANCES = KnobSpec("instances", "int", 2, 1, 50)
_AUTOSCALE = KnobSpec("autoscale_max", "int", None, 1, 50, nullable=True, min_from="instances")
_DEDUPE = KnobSpec("dedupe", "bool", False)

#: The settings of each kind of part, in the order they are read (``KNOBS`` in ``parts.ts``: change
#: them together; ``tests/test_practice_live_run.py`` pins this table and the shared cases check it).
KNOBS: dict[str, tuple[KnobSpec, ...]] = {
    "users": (),
    "outside": (),
    "load_balancer": (),
    "rate_limiter": (KnobSpec("limit_per_caller", "int", 20, 1, 1000),),
    "cdn": (),
    "service": (
        _INSTANCES,
        _AUTOSCALE,
        KnobSpec("timeout_ms", "int", 2000, 100, 30000),
        KnobSpec("retries", "int", 0, 0, 5),
        KnobSpec("shed", "bool", False),
        _DEDUPE,
    ),
    "cache": (KnobSpec("size_gb", "int", 2, 1, 64),),
    "database": (KnobSpec("size", "size", "M"), KnobSpec("standby", "bool", False)),
    "replica": (KnobSpec("count", "int", 1, 1, 10),),
    "queue": (
        KnobSpec("durable", "bool", True),
        KnobSpec("max_backlog", "int", 100000, 1000, 10000000),
    ),
    "worker": (
        _INSTANCES,
        _AUTOSCALE,
        KnobSpec("retries", "int", 3, 0, 5),
        _DEDUPE,
    ),
}

_SIZES = ("S", "M", "L")


class Clamped(NamedTuple):
    """A part's settings inside their ranges, and whether any that was stated had to change."""

    knobs: dict[str, Any]
    changed: bool


def _read_knob(spec: KnobSpec, stated: object, read: dict[str, Any]) -> tuple[Any, bool]:
    """One setting from what a drawing holds: ``(value, changed)``. ``readKnob`` in ``parts.ts``."""
    refused = (spec.default, True)
    if spec.type == "bool":
        return (stated, False) if isinstance(stated, bool) else refused
    if spec.type == "size":
        return (stated, False) if isinstance(stated, str) and stated in _SIZES else refused
    if stated is None and spec.nullable:
        return None, False
    # Not `_is_number`: a number JSON cannot hold (NaN) is refused and an infinity is clamped.
    if isinstance(stated, bool) or not isinstance(stated, int | float):
        return refused
    if isinstance(stated, float) and math.isnan(stated):
        return refused
    low: float = -math.inf if spec.low is None else spec.low
    if spec.min_from is not None:
        floor = read.get(spec.min_from)
        if isinstance(floor, int) and not isinstance(floor, bool) and floor > low:
            low = floor
    high: float = math.inf if spec.high is None else spec.high
    # `floor(x + 0.5)`, not Python's `round` (halves to even). An int is whole already, and adding
    # 0.5 to one past the float range would raise; an infinity has nothing to round.
    if isinstance(stated, int) or math.isinf(stated):
        rounded: float = stated
    else:
        rounded = math.floor(stated + 0.5)
    value = int(min(high, max(low, rounded)))  # a bound, or the rounded number: always finite
    return value, value != stated


def clamp_knobs(kind: str, raw: object = ABSENT) -> Clamped:
    """A part's settings from whatever a drawing holds, inside their ranges: ``clampKnobs``.

    ``raw`` is ``customData.tr.knobs``, or :data:`ABSENT` when the part states none. A setting that
    is missing takes its default and is no change. A ``knobs`` that is not an object, or a setting
    that is not of its type, takes the default and is a change. A count is rounded half up and moved
    to the nearest bound of its range (an infinity too, and a ``bool`` is no number). Autoscale is
    ``None`` or at least the instances, which are read before it. A setting the kind does not have
    is dropped without a change; users and outside services have none.
    """
    specs = KNOBS.get(kind, ())
    if not specs:
        return Clamped({}, False)
    stated = raw if isinstance(raw, Mapping) else None
    changed = raw is not ABSENT and stated is None
    knobs: dict[str, Any] = {}
    for spec in specs:
        value = ABSENT if stated is None else stated.get(spec.key, ABSENT)
        if value is ABSENT:
            knobs[spec.key] = spec.default
            continue
        knobs[spec.key], was_changed = _read_knob(spec, value, knobs)
        changed = changed or was_changed
    return Clamped(knobs, changed)


# ====================================================================== reading a drawing

_SHAPES = ("rectangle", "ellipse", "diamond")
_LABEL_UNITS = 80
#: What ``/[\u0000-\u001f\u007f-\u009f\s]+/`` matches in JavaScript. Python's ``\s`` differs: it has
#: no U+FEFF.
_SPACES = re.compile(r"[\x00-\x1f\x7f-\x9f\xa0  -     　﻿ ]+")


@dataclass(frozen=True)
class LivePart:
    """A part as the drawing states it, its settings inside their ranges."""

    id: str
    kind: str
    label: str
    knobs: dict[str, Any]
    #: The outside service an ``outside`` part stands for, as the drawing states it.
    outside: str | None
    #: A setting the drawing held had to be changed to fit its range.
    changed: bool


@dataclass(frozen=True)
class LiveDrawing:
    """The parts of a drawing, sorted by id, and who calls whom, sorted by caller then called."""

    parts: tuple[LivePart, ...]
    calls: tuple[tuple[str, str], ...]


def _id_of(value: object) -> str | None:
    return value if isinstance(value, str) and value != "" else None


def _bound_to(binding: object) -> str | None:
    return _id_of(binding.get("elementId")) if isinstance(binding, Mapping) else None


def _one_line(value: object) -> str:
    """One line, at most 80 UTF-16 units, with no surrogate pair cut in half (``oneLine``)."""
    if not isinstance(value, str):
        return ""
    line = _SPACES.sub(" ", value).strip(JS_WHITESPACE)
    units = line.encode("utf-16-le", "surrogatepass")
    if len(units) > _LABEL_UNITS * 2:
        units = units[: _LABEL_UNITS * 2]
        if 0xD800 <= int.from_bytes(units[-2:], "little") <= 0xDBFF:
            units = units[:-2]
        line = units.decode("utf-16-le", "surrogatepass").strip(JS_WHITESPACE)
    return line


def _outside_label(scenario: Mapping[str, Any] | None, outside_id: str) -> str | None:
    listed = scenario.get("outside") if scenario is not None else None
    if not isinstance(listed, list):
        return None
    for item in listed:
        if isinstance(item, Mapping) and item.get("id") == outside_id:
            label = item.get("label")
            return label if isinstance(label, str) else None
    return None


def read_parts(
    elements: Sequence[object], scenario: Mapping[str, Any] | None = None
) -> LiveDrawing:
    """The parts and calls of a drawing, read as ``readDesign`` reads them.

    A part is a live rectangle, ellipse or diamond whose ``customData.tr.kind`` is a part kind.
    Its label is the text bound to it (the smallest, by UTF-16 code unit, when there are several),
    flattened to one line of at most 80 units, else the name of its kind (an outside service named
    for ``scenario``'s label when it has one). A call is an arrow bound at both ends to parts.
    Junk is skipped: the elements come from the browser, and nothing here raises. The first element
    with a given id counts. Nothing is changed.
    """
    live = [e for e in elements if isinstance(e, Mapping) and e.get("isDeleted") is not True]
    labels: dict[str, str] = {}
    candidates: list[tuple[str, str, Mapping[Any, Any]]] = []
    arrows: list[Mapping[Any, Any]] = []
    seen: set[str] = set()
    for element in live:
        element_type = element.get("type")
        if element_type == "text":
            container = _id_of(element.get("containerId"))
            text = _one_line(element.get("text")) or _one_line(element.get("originalText"))
            if container is None or text == "":
                continue
            known = labels.get(container)
            if known is None or _utf16_order(text) < _utf16_order(known):
                labels[container] = text
        elif element_type == "arrow":
            arrows.append(element)
        elif isinstance(element_type, str) and element_type in _SHAPES:
            element_id = _id_of(element.get("id"))
            data = element.get("customData")
            tr = data.get("tr") if isinstance(data, Mapping) else None
            kind = tr.get("kind") if isinstance(tr, Mapping) else None
            if element_id is None or element_id in seen or not isinstance(tr, Mapping):
                continue
            if not isinstance(kind, str) or kind not in LIVE_PART_KINDS:
                continue
            seen.add(element_id)
            candidates.append((element_id, kind, tr))
    candidates.sort(key=lambda candidate: _utf16_order(candidate[0]))

    parts: list[LivePart] = []
    for element_id, kind, tr in candidates:
        label = labels.get(element_id)
        outside: str | None = None
        if kind == "outside":
            stated = tr.get("outside")
            outside = stated if isinstance(stated, str) else None
            if label is None and outside is not None:
                label = _outside_label(scenario, outside)
        clamped = clamp_knobs(kind, tr.get("knobs", ABSENT))
        parts.append(
            LivePart(
                id=element_id,
                kind=kind,
                label=PART_LABEL[kind] if label is None else label,
                knobs=clamped.knobs,
                outside=outside,
                changed=clamped.changed,
            )
        )

    joined = {part.id for part in parts}
    calls: set[tuple[str, str]] = set()
    for arrow in arrows:
        start = _bound_to(arrow.get("startBinding"))
        end = _bound_to(arrow.get("endBinding"))
        if start is not None and end is not None and start in joined and end in joined:
            calls.add((start, end))
    ordered = sorted(calls, key=lambda call: (_utf16_order(call[0]), _utf16_order(call[1])))
    return LiveDrawing(parts=tuple(parts), calls=tuple(ordered))


def parts_hash(elements: Sequence[object]) -> str:
    """A SHA-256 over the design a drawing states: each part's id, kind, settings as clamped and
    outside service, and who calls whom. Labels, order, notes, deleted and other shapes are left
    out, so two drawings with the same hash run the same."""
    drawing = read_parts(elements)
    payload = {
        "v": 1,
        "parts": [[p.id, p.kind, p.knobs, p.outside] for p in drawing.parts],
        "calls": [list(call) for call in drawing.calls],
    }
    text = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(text.encode("ascii")).hexdigest()


#: The kinds that a board starts with. A drawing of nothing else has not been designed yet.
_STARTING_KINDS = ("users", "outside")


def has_a_design(elements: Sequence[object]) -> bool:
    """Whether a drawing is a design somebody made: a part that is neither Users nor an outside
    service, and a call between parts. A blank board holds only the parts the page places for the
    person (and autosaves), so a run of it says nothing about the day's work."""
    drawing = read_parts(elements)
    return len(drawing.calls) > 0 and any(p.kind not in _STARTING_KINDS for p in drawing.parts)


# ================================================================================= a run

#: Whole rupees a month: ten million is far past anything a drawing can cost (50 services, 10
#: replicas, a 64 GB cache and a large database come to about a lakh).
MAX_COST_INR = 10_000_000
#: The most a check's worst value or total may be. No run reaches it: a million requests a second for
#: a day is under 10^11, and the units are milliseconds, seconds, rupees and counts of requests.
MAX_NUMBER = 10**12
LAST_SECOND = 86_399
GIVE_WAY_REASONS: tuple[str, ...] = ("saturated", "down", "outside_down", "retry_storm")


class LiveRunError(ValueError):
    """A posted run the server cannot store. The message is a sentence for the person."""


class StoredRunError(ValueError):
    """A stored run that does not read back: ``record_run`` could not have written it (a row edited
    by hand, or written by a bug). The message names the field, never the value."""


_UNREADABLE = "That run could not be read. Run the day again."
_ENGINE = (
    "That run came from an engine version this server does not know. Reload the page and run again."
)
_SCENARIO = "That run is of another version of this problem's day. Reload the page and run again."
_CHECKS = "That run does not have this problem's checks. Reload the page and run again."
_COST = f"The cost must be a whole number of rupees, 0 to {MAX_COST_INR:,}."
_BUDGET = "The budget check does not agree with the cost. Reload the page and run again."
_GIVE_WAY = "The first to give way could not be read."
_GIVE_WAY_REASON = "The first to give way has a reason this server does not know."
_GIVE_WAY_AT = (
    f"The first to give way must happen at a whole second of the day, 0 to {LAST_SECOND}."
)
_GIVE_WAY_PART = (
    "The part that gave way is not in your saved drawing. Save the drawing and run again."
)


def _refuse(sentence: str) -> NoReturn:
    raise LiveRunError(sentence)


def _second(value: object) -> int | None:
    """A whole second of the IST day, 0 to 86,399, or ``None``."""
    if _is_whole(value) and 0 <= value <= LAST_SECOND:
        return int(value)
    return None


def _from_zero(value: object) -> float | None:
    """A finite number from 0 to ``MAX_NUMBER``, or ``None``. An int too big for a float is not
    finite."""
    if not _is_number(value):
        return None
    try:
        number = float(value)
    except OverflowError:
        return None
    if not math.isfinite(number) or number < 0 or number > MAX_NUMBER:
        return None
    return 0.0 if number == 0 else number


def _count_up_to(value: object, high: int) -> int | None:
    """A whole number from 0 to ``high``, or ``None``."""
    if _is_whole(value) and 0 <= value <= high:
        return int(value)
    return None


def _read_result(check_id: str, raw: Mapping[Any, Any]) -> dict[str, Any]:
    held = raw.get("held")
    if not isinstance(held, bool):
        _refuse(f"The result for '{check_id}' must say whether it held, true or false.")
    times: dict[str, int | None] = {}
    for key, name in (("worst_at", "worst time"), ("from", "start"), ("to", "end")):
        stated = raw.get(key)
        times[key] = None if stated is None else _second(stated)
        if stated is not None and times[key] is None:
            _refuse(
                f"The {name} of '{check_id}' must be a whole second of the day, 0 to {LAST_SECOND}."
            )
    worst_value = _from_zero(raw.get("worst_value"))
    if worst_value is None:
        _refuse(f"The worst value of '{check_id}' must be a number from 0 to {MAX_NUMBER:,}.")
    start, end = times["from"], times["to"]
    if start is not None and end is not None and start > end:
        _refuse(f"The result for '{check_id}' starts after it ends.")
    of: int | None = None
    if raw.get("of") is not None:
        of = _count_up_to(raw.get("of"), MAX_NUMBER)
        if of is None:
            _refuse(
                f"The total behind '{check_id}' must be a whole number from 0 to {MAX_NUMBER:,}."
            )
        if of < worst_value:
            _refuse(f"The total behind '{check_id}' is smaller than its worst value.")
    return {
        "id": check_id,
        "held": held,
        "worst_at": times["worst_at"],
        "worst_value": worst_value,
        "from": start,
        "to": end,
        "of": of,
    }


def parse_run(
    body: object, scenario: Mapping[str, Any], elements: Sequence[object]
) -> dict[str, Any]:
    """A posted run summary, checked and rebuilt from the fields it states, or ``ValueError`` (a
    :class:`LiveRunError`) with a sentence for the person.

    The engine and scenario versions must be the ones the server serves, the check ids exactly the
    scenario's (the result comes back in the scenario's order), every number finite, whole where it
    counts something and inside its range, the budget check's verdict the cost against the budget
    (it is arithmetic, so a post that says otherwise is wrong), and the part that gave way a part in
    ``elements``, the stored drawing. Its label is read from there; a label in the request is never
    read.
    """
    if not isinstance(body, Mapping):
        _refuse(_UNREADABLE)
    engine = body.get("engine_version")
    if not isinstance(engine, str) or engine not in ENGINE_VERSIONS:
        _refuse(_ENGINE)
    version = body.get("scenario_version")
    if isinstance(version, bool) or not isinstance(version, int):
        _refuse(_SCENARIO)
    if version != scenario.get("version"):
        _refuse(_SCENARIO)

    wanted = [check["id"] for check in scenario.get("checks", [])]
    stated = body.get("checks")
    if not isinstance(stated, list):
        _refuse(_CHECKS)
    by_id: dict[str, Mapping[Any, Any]] = {}
    for item in stated:
        if not isinstance(item, Mapping) or not isinstance(item.get("id"), str):
            _refuse(_CHECKS)
        by_id[item["id"]] = item
    if len(stated) != len(wanted) or set(by_id) != set(wanted):
        _refuse(_CHECKS)
    checks = [_read_result(check_id, by_id[check_id]) for check_id in wanted]

    cost = _count_up_to(body.get("cost_inr"), MAX_COST_INR)
    if cost is None:
        _refuse(_COST)
    for spec, result in zip(scenario.get("checks", []), checks, strict=True):
        budget = spec.get("inr") if spec.get("kind") == "budget" else None
        if (
            isinstance(budget, int)
            and not isinstance(budget, bool)
            and result["held"] != (cost <= budget)
        ):
            _refuse(_BUDGET)  # the verdict is the cost against the budget and nothing else

    give_way: dict[str, Any] | None = None
    raw = body.get("first_to_give_way")
    if raw is not None:
        if not isinstance(raw, Mapping):
            _refuse(_GIVE_WAY)
        reason = raw.get("reason")
        if not isinstance(reason, str) or reason not in GIVE_WAY_REASONS:
            _refuse(_GIVE_WAY_REASON)
        at = _second(raw.get("at"))
        if at is None:
            _refuse(_GIVE_WAY_AT)
        element_id = raw.get("element_id")
        part = next((p for p in read_parts(elements, scenario).parts if p.id == element_id), None)
        if part is None:
            _refuse(_GIVE_WAY_PART)
        give_way = {"element_id": part.id, "label": part.label, "reason": reason, "at": at}

    return {
        "engine_version": engine,
        "scenario_version": version,
        "checks": checks,
        "cost_inr": cost,
        "first_to_give_way": give_way,
    }


def _read_back(stored: Mapping[Any, Any]) -> dict[str, Any]:
    """A stored run, checked as strictly as ``parse_run`` checks a posted one, or
    :class:`StoredRunError`.

    What the page gets is validated again by its response schema, and a row that fails there is a
    500 for a person who only opened their answer. So the row is held to what ``record_run`` writes:
    ``at`` and ``runs`` (a count from 1), each check as ``parse_run`` reads one (its id as a scenario
    names them), the cost, and the part that gave way with its label. ``parts_hash`` and the versions
    are not read here: ``current`` compares them and a wrong one is simply not a match.
    """
    at, runs = stored.get("at"), stored.get("runs")
    if not isinstance(at, str):
        raise StoredRunError("at is not text")
    if isinstance(runs, bool) or not isinstance(runs, int) or runs < 1:
        raise StoredRunError("runs is not a count")
    listed = stored.get("checks")
    if not isinstance(listed, list) or not listed:
        raise StoredRunError("checks is not a list of results")
    checks: list[dict[str, Any]] = []
    for item in listed:
        check_id = item.get("id") if isinstance(item, Mapping) else None
        if not isinstance(check_id, str) or not _ID.fullmatch(check_id):
            raise StoredRunError("a check has no readable id")
        try:
            checks.append(_read_result(check_id, item))
        except LiveRunError as error:
            raise StoredRunError("a check's result does not read back") from error
    cost = _count_up_to(stored.get("cost_inr"), MAX_COST_INR)
    if cost is None:
        raise StoredRunError("cost_inr is not rupees")
    give_way: dict[str, Any] | None = None
    raw = stored.get("first_to_give_way")
    if raw is not None:
        if not isinstance(raw, Mapping):
            raise StoredRunError("first_to_give_way is not an object")
        element_id, label, reason = raw.get("element_id"), raw.get("label"), raw.get("reason")
        at_second = _second(raw.get("at"))
        if (
            not isinstance(element_id, str)
            or not isinstance(label, str)
            or reason not in GIVE_WAY_REASONS
            or at_second is None
        ):
            raise StoredRunError("first_to_give_way does not read back")
        give_way = {"element_id": element_id, "label": label, "reason": reason, "at": at_second}
    return {
        "at": at,
        "runs": runs,
        "checks": checks,
        "cost_inr": cost,
        "first_to_give_way": give_way,
    }


def run_view(
    stored: Mapping[str, Any], scenario: Mapping[str, Any], elements: Sequence[object]
) -> dict[str, Any]:
    """A stored run as the page gets it: the verdicts counted, the budget the scenario names, and
    whether it is ``current``. :class:`StoredRunError` when the row does not read back.

    ``current`` says the run is of the drawing as it is stored now (its parts hash is the stored
    drawing's), of the scenario version the problem has now, by an engine version the server still
    accepts. Anything else, the drawing changed in another tab included, is an earlier run.
    """
    run = _read_back(stored)
    budget = next(
        (c.get("inr") for c in scenario.get("checks", []) if c.get("kind") == "budget"), None
    )
    engine = stored.get("engine_version")
    current = (
        stored.get("parts_hash") == parts_hash(elements)
        and stored.get("scenario_version") == scenario.get("version")
        and isinstance(engine, str)
        and engine in ENGINE_VERSIONS
    )
    checks = run["checks"]
    return {
        "at": run["at"],
        "runs": run["runs"],
        "held": sum(1 for check in checks if check["held"]),
        "total": len(checks),
        "checks": checks,
        "cost_inr": run["cost_inr"],
        "budget_inr": budget,
        "first_to_give_way": run["first_to_give_way"],
        "current": current,
    }


def live_run_view(
    stored: object, scenario: Mapping[str, Any] | None, elements: Sequence[object]
) -> dict[str, Any] | None:
    """What a page read shows of ``stored``, whatever the answer row holds: :func:`run_view`, or
    ``None`` when there is no run, the problem has no scenario (it was taken out since), or the row
    does not read back (a run nobody could see is no run, and a page is never a 500 for it)."""
    if not isinstance(stored, Mapping) or scenario is None:
        return None
    try:
        return run_view(stored, scenario, elements)
    except StoredRunError:
        return None


# ======================================================================= what the model is told
#
# Feedback (``domain/practice_design_feedback.py``) reads a drawing as text and, when the person has
# run the day, the lines of that run. Both come from a drawing and a run anyone can edit, so every
# value is read, never trusted: a setting is clamped (``clamp_knobs``), a number is checked before
# it is printed, and a label is flattened, bounded and stripped of fence material.

#: One line for each of at most this many checks, one for the part that gave way and one for the
#: cost. The prompt holds what it is given to the same numbers (``RUN_LINE_CHARS`` a line), so the
#: run can never take more than a fixed share of the token cap.
MAX_CHECK_LINES = 12
MAX_RUN_LINES = MAX_CHECK_LINES + 2
RUN_LINE_CHARS = 240
_CHECK_LABEL_CHARS = 120
_PART_LABEL_CHARS = 80
#: A budget check's own limit in ``parse_live``.
_MAX_BUDGET_INR = 100_000_000
#: A share is a fraction from 0 to 1, give or take what float arithmetic leaves.
_SHARE_SLACK = 1e-9

#: A setting's words, where it is not a switch and not a count. ``{}`` is the value.
_KNOB_TEXT: dict[str, str] = {
    "limit_per_caller": "limit {} per caller",
    "autoscale_max": "autoscale to {}",
    "timeout_ms": "timeout {} ms",
    "retries": "retries {}",
    "size_gb": "{} GB",
    "size": "size {}",
    "max_backlog": "max backlog {}",
}
#: Settings that say how many of a part there are: written after the part's name, as in ``×3``.
_MULTIPLIERS = frozenset({"instances", "count"})

_GIVE_WAY_WORDS: dict[str, str] = {
    "saturated": "saturated",
    "down": "down",
    "outside_down": "outside service down",
    "retry_storm": "retry storm",
}


def _kind_word(kind: str) -> str:
    """The name of a kind of part inside a sentence: ``read replica``, but ``CDN``."""
    label = PART_LABEL[kind]
    return label if label.isupper() else label[0].lower() + label[1:]


def part_note(element: Mapping[str, Any]) -> str | None:
    """What a part is and how it is set, for the model, or ``None`` for an element that is no part.

    ``database, size M, standby on`` and ``service ×3, autoscale to 8, timeout 2000 ms, retries 2,
    dedupe on``. The settings are those of ``clamp_knobs``, so a value edited into the saved
    drawing is read as the page reads it, an unknown key is ignored, and no text of the drawing's
    own can reach the note: it is built from the kind (one of ours), numbers and a size. A count or
    a size is always said; a switch only when it is on, except one that is normally on (``durable``),
    which is said either way; autoscale only when there is a limit. A kind with nothing to set is
    named alone (``users``). An element with no usable id is no part, as for ``read_parts``: the run
    would not count it, so the model is not told it is one.
    """
    if not isinstance(element, Mapping) or element.get("type") not in _SHAPES:
        return None
    if _id_of(element.get("id")) is None:
        return None
    data = element.get("customData")
    tr = data.get("tr") if isinstance(data, Mapping) else None
    kind = tr.get("kind") if isinstance(tr, Mapping) else None
    if not isinstance(kind, str) or kind not in LIVE_PART_KINDS or not isinstance(tr, Mapping):
        return None
    knobs = clamp_knobs(kind, tr.get("knobs", ABSENT)).knobs
    head = _kind_word(kind)
    said: list[str] = []
    for spec in KNOBS.get(kind, ()):
        value = knobs[spec.key]
        if spec.key in _MULTIPLIERS:
            head += f" ×{value}"
        elif spec.type == "bool":
            if value or spec.default is True:
                said.append(f"{spec.key} {'on' if value else 'off'}")
        elif value is not None:
            template = _KNOB_TEXT.get(spec.key, f"{spec.key.replace('_', ' ')} {{}}")
            said.append(template.format(value))
    return ", ".join([head, *said])


def _in_number(value: float) -> str:
    """A whole number grouped as en-IN (12,34,567), rounded half up: ``inNumber`` in
    ``frontend/lib/live/checks.ts``. ``value`` is finite and not negative."""
    digits = str(math.floor(value + 0.5))
    if len(digits) <= 3:
        return digits
    head = re.sub(r"\B(?=(\d{2})+$)", ",", digits[:-3])
    return f"{head},{digits[-3:]}"


def _percent(share: float) -> str:
    """A share as ``percent`` in ``checks.ts`` writes it: whole from 10%, a decimal from 1%, two from
    0.01%, ``under 0.01%`` below that."""
    x = share * 100
    if x >= 10:
        return f"{math.floor(x + 0.5)}%"
    if x >= 1:
        return f"{math.floor(x * 10 + 0.5) / 10:g}%"
    if x >= 0.01:
        return f"{math.floor(x * 100 + 0.5) / 100:g}%"
    return "under 0.01%" if x > 0 else "0%"


def _clock_text(seconds: int) -> str:
    """``12:54`` for a second of the IST day (``clockOf``)."""
    return f"{seconds // 3600:02d}:{seconds % 3600 // 60:02d}"


def _share(value: object) -> float | None:
    """A fraction of 0 to 1, or ``None``."""
    number = _from_zero(value)
    if number is None or number > 1 + _SHARE_SLACK:
        return None
    return min(number, 1.0)


def _worst_text(kind: str, value: float, of: int | None) -> str | None:
    """What the worst of a check was, in the unit of its kind: ``worst 319 s``. ``None`` for a kind
    with no such figure (the budget's is the cost line) and for one that cannot be said."""
    if kind in ("latency", "delay") and value == 0:
        return "no request was answered"  # a second with nobody answered has no p99 of its own
    if kind == "latency":
        return f"worst {_in_number(value)} ms"
    if kind == "delay":
        return f"worst {_in_number(value)} s"
    if kind in ("errors", "fresh"):
        share = _share(value)
        if share is None:
            return None
        what = "of requests failed" if kind == "errors" else "of reads stale"
        return f"worst {_percent(share)} {what}"
    if kind == "stored" and value == 0:
        return "writes were refused"  # none lost: the check broke on the writes it turned away
    if kind in ("stored", "duplicates"):
        count = _in_number(value)
        total = f" of {_in_number(of)}" if of is not None and of >= value else ""
        what = "writes lost" if kind == "stored" else "repeats applied twice"
        return f"worst {count}{total} {what}"
    return None


def _check_line(label: str, kind: str, held: bool, outcome: Mapping[Any, Any]) -> str:
    """``Live day: <label>: held.`` or ``: broke, worst 319 s at 12:54.`` or, when the check has no
    worst moment or none that can be believed, ``: broke.``"""
    if held:
        return f"Live day: {label}: held."
    at = _second(outcome.get("worst_at"))
    value = _from_zero(outcome.get("worst_value"))
    worst: str | None = None
    if value is not None and (at is not None or (kind == "stored" and value == 0)):
        total = _count_up_to(outcome.get("of"), MAX_NUMBER)
        said = _worst_text(kind, value, total)
        if said is not None:
            worst = said if at is None else f"{said} at {_clock_text(at)}"
    return f"Live day: {label}: broke{'' if worst is None else f', {worst}'}."


def _check_lines(results: object, checks: object) -> list[str]:
    """One line for each check of the scenario that the run has an outcome for, in the scenario's
    order. Past ``MAX_CHECK_LINES`` the checks that broke are kept before those that held."""
    if not isinstance(results, list) or not isinstance(checks, list):
        return []
    outcomes: dict[str, Mapping[Any, Any]] = {}
    for item in results:
        if isinstance(item, Mapping) and isinstance(item.get("id"), str):
            outcomes.setdefault(item["id"], item)
    rows: list[tuple[bool, int, str]] = []
    for index, check in enumerate(checks):
        if not isinstance(check, Mapping) or not isinstance(check.get("id"), str):
            continue
        outcome = outcomes.get(check["id"])
        label = clean_line(check.get("label"), _CHECK_LABEL_CHARS)
        held = outcome.get("held") if outcome is not None else None
        if outcome is None or not label or not isinstance(held, bool):
            continue
        kind = check.get("kind")
        rows.append(
            (held, index, _check_line(label, kind if isinstance(kind, str) else "", held, outcome))
        )
    kept = sorted(rows, key=lambda row: (row[0], row[1]))[:MAX_CHECK_LINES]
    return [line for _, _, line in sorted(kept, key=lambda row: row[1])]


def _part_label(way: Mapping[Any, Any], part_labels: Mapping[str, str] | None) -> str:
    """The name of the part that gave way: as the drawing names it now when ``part_labels`` knows it,
    else as the run stored it."""
    element_id = way.get("element_id")
    now = part_labels.get(element_id) if part_labels and isinstance(element_id, str) else None
    for candidate in (now, way.get("label")):
        label = clean_line(candidate, _PART_LABEL_CHARS) if isinstance(candidate, str) else ""
        if label:
            return label
    return ""


def _give_way_line(way: object, part_labels: Mapping[str, str] | None) -> str | None:
    if way is None:
        return "First to give way: none."
    if not isinstance(way, Mapping):
        return None
    label = _part_label(way, part_labels)
    at = _second(way.get("at"))
    if not label or at is None:
        return None
    reason = way.get("reason")
    said = _GIVE_WAY_WORDS.get(reason) if isinstance(reason, str) else None
    return f"First to give way: {label} at {_clock_text(at)}{'' if said is None else f', {said}'}."


def _cost_line(cost: object, budget: object) -> str | None:
    spent = _from_zero(cost)
    if spent is None or spent > MAX_COST_INR:
        return None
    limit = _from_zero(budget)
    of = f" of ₹{_in_number(limit)}" if limit is not None and 1 <= limit <= _MAX_BUDGET_INR else ""
    return f"Cost ₹{_in_number(spent)} a month{of}."


def run_lines(
    live_run: Mapping[str, Any],
    scenario: Mapping[str, Any],
    part_labels: Mapping[str, str] | None = None,
) -> list[str]:
    """What a run measured, as lines for the model:

    ``Live day: Customers see a new status within 5 s: broke, worst 319 s at 12:54.`` for each check
    (``held.`` for one that held), ``First to give way: Status worker at 12:24, saturated.`` (or
    ``none.``) and ``Cost ₹31,650 a month of ₹45,000.``

    ``live_run`` is the run as the page gets it (``run_view``): it is read only when its ``current``
    is ``True``, so a run of an earlier drawing, or one that does not say, adds nothing. The checks
    are named by ``scenario``; a check the run has no outcome for gets no line. ``part_labels`` maps a
    part's element id to the name the drawing gives it now, which is used for the part that gave way
    when it has one, since a rename does not make a run an earlier one. A time is a second of the IST
    day, the worst of a delay is in seconds, and a number is written only when it is one: a value that
    is missing, not finite or out of its range leaves its figure or its line out, and nothing here
    raises.
    """
    if not isinstance(live_run, Mapping) or live_run.get("current") is not True:
        return []
    if not isinstance(scenario, Mapping):
        return []
    lines = _check_lines(live_run.get("checks"), scenario.get("checks"))
    if "first_to_give_way" in live_run:
        way = _give_way_line(live_run["first_to_give_way"], part_labels)
        if way is not None:
            lines.append(way)
    cost = _cost_line(live_run.get("cost_inr"), live_run.get("budget_inr"))
    if cost is not None:
        lines.append(cost)
    return lines


def current_run_lines(
    stored: object, scenario: Mapping[str, Any] | None, elements: Sequence[object]
) -> list[str]:
    """The lines of the run stored on an answer when it is the current run of ``elements``, the
    saved drawing, and else none. A row that does not read back as a run (``live_run_view`` says
    ``None``) adds nothing. Nothing is caught here: a failure past that is a bug, and the caller
    decides what to say about it."""
    if scenario is None:
        return []
    view = live_run_view(stored, scenario, elements)
    if view is None:
        return []
    labels = {part.id: part.label for part in read_parts(elements, scenario).parts}
    return run_lines(view, scenario, labels)
