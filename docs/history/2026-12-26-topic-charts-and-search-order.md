# Topic charts and search order

2026-11-27 to 2026-12-26 (PR 844). Behaviour in [specs/podcasts.md](../specs/podcasts.md), the choice in [D405](../decisions/entries/D405.md).

## What changed

- Topic shelves and the top shows follow Apple's chart; Search is led by Apple's order and lists 20 shows.
- List covers ask for the 256 width; the page asks each route in its canonical form, so no request spends a redirect.
- Podcast answers carry `Server-Timing` (index, Apple, total).

## What the review changed

The draft was a month old when it was merged with the first-run work (#842), and its review found six faults. Each has a test that failed on the draft but the first:

- Covers and extras had no cap at all; they now have their own.
- Up to 20 shows with no page led a search and hid the ones that open.
- An index outage was kept as Apple's rows for a day.
- `0000256` and `256` were two cache entries, each a fetch and a resize.
- Seven cold shelves could send 210 index calls at once.
- Every search took one of the Apple slots that searches only Apple can answer need.

Found on the last read: a chart that failed kept the trending list for six hours, and a chart with shows the index lacks was never kept long.

Found after the merge, by a review that had not finished: the five-slot line for chart lookups also held shows already kept, and it had no end when the index was slow. Only a new call takes a slot now, and a lookup with no turn in 10 seconds counts as unanswered, so the shelf is kept five minutes or the trending list stands in.
