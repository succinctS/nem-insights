# 0013: Browser tests on an invented market, and a weekly load of a real day

Status: Proposed, 2026-12-24

## Decision

- Browser tests open every view at desktop and phone size, in light and dark. They fail on a page error,
  sideways scrolling or a breach of the WCAG 2.2 AA rules that `axe` can detect.
- They run on an invented market. `tests/make_site_data.py` writes reports in AEMO's format and puts them
  through the real pipeline, so the tests also prove that the export and the site agree.
- Once a week GitHub Actions loads one real day from NEMWeb. AEMO renames and adds columns between
  versions, and this shows a break before a visitor sees it.

## Alternatives

- **Test against a saved real day.** It would put AEMO data in the repository and never change.
- **Load a real day in every pull request.** Slow, and an outage at AEMO would block unrelated work.

## Consequences

- Automated rules find only some accessibility problems. Keyboard use still needs a person.
- GitHub pauses scheduled workflows in a public repository after 60 days with no activity.
