# Instruction file review

The repository has one agent instruction file, `CLAUDE.md`. There is no `AGENTS.md`.
Each review checks `CLAUDE.md` against the code and records what it decided, so
the next review can skip what is settled here.

Why it matters: coding agents follow an instruction file over the code it
describes, even when they notice the two disagree (Xu and Wu, "Stale Instruction
Files Override the Code in Coding Agents", arXiv 2610.30571). A stale line is
therefore one an agent acts on.

## 2026-11-30

Checked and accurate at the time: the migration chain (`001`–`026` and
`20260724_add_job_applications.py`); every service, domain, frontend and spec
file that is named; the outreach, practice and budget constants; the sourcing
thresholds; every scheduled workflow's `CRON_TOKEN` gate and the company-map
schedule; `MODEL_VISIBLE_CARD_KINDS`; the events User-Agent; the pgvector cast;
`FEATURES.outreach`; no icon library in `frontend/package.json`; the ruff
first-party list; `strict = true` for mypy.

### Rules changed

| Rule | Change |
|---|---|
| "a slowapi rate limiter (100/min default)" | Now describes `RateLimitMiddleware` in `api/rate_limit.py` (100 per 60 s, 10 per 300 s on auth) and says the `slowapi` dependency is unused. |
| "`api/dependencies.py` provides … current-user" | The current user is `api.auth.get_current_user`, which routers wrap in a local `get_current_user_id`. |
| "Routers stay thin" | Names `applications.py`, `auth.py`, `ingest.py`, `interview.py` and `search.py` as known debt that should not be copied. |
| The agent graph's routes | Adds `node_general`. |
| The frontend page list ("… settings, auth") | Lists the directories that exist; there is no `auth` page. |
| "`stitch/` — static HTML/JSON design mockups" | Says it is git-ignored and lives only in the main checkout. |
| "`frontend/lib/api.ts` is the single API client" | Limited to signed-in pages; names `lib/public-api.ts` and the three other files that call `fetch` directly. |

### Rules kept on purpose

These rules are right, and the code broke them, so the code was fixed and the
rule left as written. Don't soften them to match the code.

| Rule | What broke it, and the fix | Reason it stays |
|---|---|---|
| "Never write `datetime.now()` into `posted_at`/`source_posted_at`" | `to_job_kwargs` in `ingestion/parsers/schemas.py` and the LinkedIn, Freshersworld, Naukri, Indeed and Instahyre scrapers stamped the clock. They now leave `posted_at` empty. `tests/test_source_contracts.py::test_no_source_stamps_the_clock_as_a_publish_date` and `tests/test_ingestion.py` hold the rule. | A made-up publish date makes a row look posted today. The UI sends no date filter, and recency ranking already falls back to `created_at`. |
| "Groq model ids live in `config/settings.py` … don't hardcode them" | `JDParser`, `CandidateEvaluator` and `LearningPathGenerator` had a `_DEFAULT_MODEL` of their own. They now default to `settings.groq_fast_model`, which `tests/test_model_settings.py` checks. | A retired model has to be swappable from `.env`. |

### Open: left for the owner to decide

These were raised because they touch verification or a permission boundary.
They are not settled, so the next review should raise them again.

- **Coverage gate.** `CLAUDE.md` says `fail_under = 70`; `pyproject.toml` says 60.
- **Type checking.** `mypy .` reports about 1,500 errors. CI runs `mypy . || true`,
  and the pre-commit mypy hook skips `services/` and `domain/`, so "mypy runs in
  strict mode" is not enforced.
- **`api/routers/auth.py`** queries `users` directly. Should it stay an exception,
  or move into a service?
- **A code-versus-file precedence rule.** This would be the paper's fix, scoped
  so that descriptive facts follow the code while "never"/"only" rules win.
