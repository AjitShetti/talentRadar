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

Pure rules: no I/O, no clock, no model.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass, field
from typing import Any, NoReturn, TypeGuard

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
