"""practice: keep the newest Live day run on a design answer

Revision ID: 027_practice_live_run
Revises: 026_job_boards
Create Date: 2026-12-01 00:00:00.000000

Why this exists
---------------
Live day (docs/superpowers/specs/2026-12-01-live-day-design.md, section 9.2) runs a simulated day
on a person's drawing in their browser and posts a summary of it. The server keeps the newest one on
the answer so the page can show it later and feedback can read it:

* ``practice_design_answers.live_run`` is that summary (each check's verdict, the cost, the part that
  gave way and the label it had in the drawing), how many runs the answer has had, and the hash of
  the drawing's parts that run was made of. A drawing saved afterwards no longer matches the hash,
  which is how the page knows the run is of an earlier drawing.

Retention clears the run with the drawing, after 180 days. No other table or column changes, and
the column has no default, so an existing answer simply has no run. Both statements are IF NOT
EXISTS / IF EXISTS, so the migration is safe on a database created from ``models.py`` metadata
directly.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "027_practice_live_run"
down_revision: str | None = "026_job_boards"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE practice_design_answers ADD COLUMN IF NOT EXISTS live_run JSONB;")


def downgrade() -> None:
    op.execute("ALTER TABLE practice_design_answers DROP COLUMN IF EXISTS live_run;")
