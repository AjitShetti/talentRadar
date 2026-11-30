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

These rules are right. The code breaks them, so the code should change, not the
rule. Don't soften them to match the code.

| Rule | Where the code breaks it | Reason it stays |
|---|---|---|
| "Never write `datetime.now()` into `posted_at`/`source_posted_at`" | `ingestion/parsers/schemas.py` (`to_job_kwargs`), `ingestion/scrapers/indian_boards_scraper.py`, `ingestion/scrapers/stealth_boards_scraper.py` | A made-up publish date makes rows look posted today and misleads recency and staleness. The fix is in code. The `to_job_kwargs` comment says trend date-range queries rely on the value, so they need `coalesce(posted_at, created_at)` first. |
| "Groq model ids live in `config/settings.py` … don't hardcode them" | `_DEFAULT_MODEL` in `agents/evaluator.py`, `agents/learning_path.py` and `ingestion/parsers/jd_parser.py` | A retired model has to be swappable from `.env`. The fix is to read `settings.groq_fast_model`. |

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
