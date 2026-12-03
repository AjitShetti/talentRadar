"""
tests/test_practice_live_pins.py
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
Each shipped Live day block is pinned to its ``version``.

A run is stored with the scenario ``version`` it ran against, and ``current`` is false once that
version changes. A block edited in place, a check's limit or a flow's rate, with the same ``version``
would leave every stored run looking current for a day it no longer describes. So the SHA-256 of
each block (canonical JSON: sorted keys, no spaces, ASCII) is written here beside its ``version``.

Changing a ``live`` block fails this test until its ``version`` is bumped, and then until the pin
below is updated to the new version and hash. A new live problem adds a line. The hash is of the
parsed JSON, so line endings and indentation in the file do not matter.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from services.practice.design_catalogue import DESIGN_DIR

#: slug -> (scenario version, SHA-256 of the block as canonical JSON).
PINS: dict[str, tuple[int, str]] = {
    "lunch-rush-order-status": (
        1,
        "a39681eb7e064ebba9aff97401dce412fb9ce67327e00994b918f1f2fb71fe93",
    ),
    "transit-card-top-up": (
        1,
        "9f04cd6c9984160e535494a2566b2bddfc0d92482dd587b4fbc19443d2eff1ed",
    ),
    "partner-api-limits": (
        1,
        "93dff378f8fc5b88da8f0f65f339fba4162ff4e5319879f26d48c7462bc3ab86",
    ),
    "fraud-score-at-checkout": (
        1,
        "561c80348ab93dde0d98ec24e12f330d5309f701b07153fc2cc7dfabf672eb2a",
    ),
    "clickstream-to-warehouse": (
        1,
        "adcd0c6679e229e5052efd0a15300cf21a2308fc49dce7c1f5b5a582a1090f4d",
    ),
    "college-fest-tickets": (
        1,
        "5639b1212411c3f3fc068639dd7fb7a99764ae37b5cab826fabe44a2abf4ec64",
    ),
    "live-sales-tile": (
        1,
        "faf9b16b9976801cb25f122f05eba92a9779cc1678ce2bd176bef975266ee0d8",
    ),
    "monthly-salary-run": (
        1,
        "ea85563c78f9cc349209efa450191a729a055163256b0fdf1af705f18c58d52e",
    ),
    "webhooks-that-arrive": (
        1,
        "444704d68d0a173535078a58ecf8b13fecc0cde2b0e4d86af8ca49fe9b55461b",
    ),
    "otp-abuse": (
        1,
        "466d56842cad267957f82f9bcf14cc8f8ae61bb21852ced306868c7fbfb46975",
    ),
    "big-report-exports": (
        1,
        "a0c06c6c9e9d3bfe73cdaf48b06680d82744bea20cc5feb8046c14689496d759",
    ),
    "mock-test-rankings": (
        1,
        "d0848c1a79be549059656a9e24abd78248ac06a9b4cc5c7cbcb93a98ba42bce2",
    ),
}

HOW_TO_FIX = (
    "Bump `version` in that problem's `live` block (a run stored against the old one is then an "
    "earlier run), and set its line in PINS in tests/test_practice_live_pins.py to the new version "
    "and hash."
)


def digest(block: object) -> str:
    """SHA-256 of a block as canonical JSON."""
    text = json.dumps(block, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(text.encode("ascii")).hexdigest()


def shipped_blocks() -> dict[str, dict[str, Any]]:
    """Every checked-in ``live`` block, by problem slug."""
    blocks: dict[str, dict[str, Any]] = {}
    for file in sorted(Path(DESIGN_DIR).glob("*.json")):
        problem = json.loads(file.read_text("utf-8"))
        if problem.get("live") is not None:
            blocks[problem["slug"]] = problem["live"]
    return blocks


def pin_problem(slug: str, block: dict[str, Any]) -> str | None:
    """Why ``block`` does not match its pin, or ``None`` when it does."""
    pinned = PINS.get(slug)
    if pinned is None:
        return f"{slug} has a live block and no pin. Add (version, hash) to PINS."
    version, sha = pinned
    now = (block.get("version"), digest(block))
    if now == (version, sha):
        return None
    if now[0] == version:
        return (
            f"The live block of {slug} changed and its version is still {version}. {HOW_TO_FIX} "
            f"(its hash now is {now[1]})"
        )
    return (
        f"The live block of {slug} is at version {now[0]} but PINS says {version}. "
        f"{HOW_TO_FIX} (its hash now is {now[1]})"
    )


def test_every_shipped_live_block_matches_its_pinned_version_and_hash() -> None:
    blocks = shipped_blocks()
    problems = [reason for slug, block in blocks.items() if (reason := pin_problem(slug, block))]
    assert problems == []
    assert set(PINS) == set(blocks), "a pin for a problem that has no live block, or the reverse"


def test_editing_a_block_without_bumping_its_version_fails_with_what_to_do() -> None:
    slug, block = next(iter(shipped_blocks().items()))
    edited = {**block, "seed": int(block["seed"]) + 1}
    reason = pin_problem(slug, edited)
    assert reason is not None
    assert "still" in reason and "Bump `version`" in reason and "PINS" in reason


def test_a_bumped_version_asks_for_the_pin_to_be_updated() -> None:
    slug, block = next(iter(shipped_blocks().items()))
    bumped = {**block, "version": int(block["version"]) + 1}
    reason = pin_problem(slug, bumped)
    assert reason is not None and "PINS says" in reason and "PINS" in reason


def test_a_block_with_no_pin_is_asked_for_one() -> None:
    reason = pin_problem("a-new-problem", {"version": 1})
    assert reason is not None and "no pin" in reason


def test_the_hash_does_not_depend_on_key_order_or_line_endings() -> None:
    assert digest({"b": 1, "a": [1, 2]}) == digest({"a": [1, 2], "b": 1})
    assert digest({"label": "₹45,000"}) == digest(json.loads('{"label": "\\u20b945,000"}'))
