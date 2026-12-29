# Decisions

Time: started [..], stopped [..]. Planning before the timer: [..].

## Built
- `POST /handover` and a plain HTML view, served by one Fastify app.
- One Gemini call links and classifies entries. Code does parsing, the 07:00 cutoff, state, priority and checks.

## Skipped
- Database: each request carries its full history.
- React and NestJS: setup cost with little gain at this size.
- Passport deadline calculation, authentication, persistent cache.
- A separate "resolved overnight" section: state is shown on each item.

## Reconciliation
The model reports evidence per entry: issue, progress, resolution, assumption or note. Code decides state. A resolution counts only with a quote found verbatim in the source, without hedging words, and matching the room. A later issue reopens the thread. Doubtful threads stay open.

## Grouping and display
One thread per room, joined by an optional group. A group needs a shared source or a shared category. Each member keeps its own state and sources. Items resolved before this shift are hidden unless their group is still open; `omittedResolved` counts them.

## Grounding
- Sources are verbatim text split by code.
- Later entries are removed before the model sees anything.
- Unknown refs and numbers absent from cited entries are rejected, with one retry, then 502.
- Skipped or unclassifiable entries are shown as "Unclassified". Their `pending` priority and state are placeholders required by the API shape.
- Log text is declared untrusted. The model has no tools.

## Limits
- A real quote can still be misread as proof. A wrongly resolved item disappears the next morning.
- Grouping and splitting by room depend on the model.
- Item text, category and linking come from the model. The checks don't verify names, causes or meaning.
- Results can differ between runs. The cache is in memory only.
- Prose without a "morning 28 May" style header is flagged undated and can't be cut off.
- Prompt injection is reduced, not prevented.
- Free-tier quotas won't cover many hotels, and real guest data shouldn't go through a free tier.
- Logs don't record which rule set each state and priority.
- No tests for injection or HTML rendering.
- Known misses in the sample: [list from your last run]

## AI use
AI helped most with planning, finding traps in the data and writing the first version.

Claim verified: the first version's output was assumed usable because its code checks passed.
- Checked against: the source files and my expected results for 30 May.
- Ran: generated 30 May in the browser.
- Result: finished check-ins appeared under "Act now", passports were split into three items and 4 entries were unclassified.
- Fix: prompt definitions, a retry for skipped entries and a rule keeping doubtful threads open. A second run was much better but still missed [..].
- After the latest fix: [result]. Commit: [hash].

## Hours 3 to 6
1. An evaluation script with expected results for 29 and 30 May, run several times.
2. Calculate passport deadlines in code.
3. Check names and amounts, not only numbers.
4. Persist results so repeat requests match.
