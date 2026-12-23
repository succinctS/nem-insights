# CLAUDE.md

Data platform and public dashboards over AEMO's public NEM data. Python 3.12, DuckDB, Parquet.
Start with `README.md`, then `docs/architecture.md`. Decisions are in `docs/adr`.

## Commands

```bash
python -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"
pytest                                # synthetic data, no network
ruff check . && ruff format --check .
nem run --date 2026-12-21             # load one archived day into ./data
nem show --date 2026-12-21
```

## Rules

- Azure Australia East only. Infrastructure is Bicep. CI/CD is GitHub Actions.
- Ask the owner before creating anything in Azure that costs money.
- No client names, client data, client code or credentials. Public or synthetic data only.
  Never commit `data/`.
- Work on a branch and open a pull request.
- A significant decision needs an ADR in `docs/adr`, added to the index there.
- Every page or export that shows the data must credit AEMO. See "Data source and terms" in
  the README.

## Conventions that are easy to get wrong

- Timestamps are NEM time (UTC+10, never daylight saving) and mark the **end** of a five-minute
  interval. Midnight belongs to the day before. Use `config.market_date`.
- Price comes from `intervention = 0`. Demand and flows come from the highest `intervention`.
- Bronze files are never edited. Silver and gold partitions are rebuilt whole, never appended to.
- Read MMS columns by name. AEMO adds columns between data model versions.
- The fuel mix excludes rooftop solar. Say so wherever it is shown.
- A new financial year needs a new entry in `config.MARKET_PRICE_CAPS`.
- Tests build reports with `tests/fake_nemweb.py`. They must not reach the network.
