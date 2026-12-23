# ArchPilot Night Shift — submission evidence

This package documents a genuine, completed six-hour ArchPilot run in **read-only analysis** mode. It was exported from the persisted shift journal and saved morning report without rerunning the shift. All timestamps are the original UTC values.

| Run milestone | Recorded value |
| --- | --- |
| Started | `2026-12-22T16:47:51.201Z` |
| Planned end | `2026-12-22T22:47:51.201Z` |
| Finished | `2026-12-22T22:47:51.207Z` |
| Elapsed | 6 hours and 6 milliseconds |

The shift finished with **172 distinct findings**, **4 review-ready plans**, and **10 / 64 model requests used**. The ceiling of 64 applied to the shift as a whole. The two repository workflows reached their final states early in the window; the shift continued polling until its scheduled end. A poll is a scheduled check, not another scan or model request.

## Repository outcomes

| Repository | Workflow outcome | Confirmed | Advisories | Review-ready plans | Model requests |
| --- | --- | ---: | ---: | ---: | ---: |
| ShopLite | Succeeded; evidence complete | 34 | 2 | 4 | 4 |
| Habit Flow | Incomplete; partial evidence only | 121 | 15 | 0 | 6 |

Habit Flow's saved report lists `INVENTORY_WARNINGS` (inventory warnings were recorded), `UNCLASSIFIED_FILES` (some files could not be assigned to an architecture layer), and `PARTIAL_DECLARATIONS` (some declarations were only partially parsed). Its recorded findings are included in the totals, but they do not establish a complete architecture assessment. No architecture score is claimed for Habit Flow. The shift finishing does not change that workflow's incomplete outcome.

The four plans were ready for human review, not implemented fixes or evidence that a candidate passed tests or a quality gate. Tirion was not dispatched during this run.

## Files and public scope

- [`night-shift.log`](night-shift.log) contains all **80 persisted shift events** in journal order, including **72 polls**, both repositories' snapshot events, and the start and finish. Only timestamps, event names, repository display names and recorded categorical codes are shown. `never_run` on the start event is the scheduler's reason for starting a new shift, not its final status.
- [`morning-report.json`](morning-report.json) contains the persisted shift totals and per-repository outcome counts. It is an aggregate export, not a raw agent transcript.

The package omits credentials, private source code, file paths, commit and job identifiers, raw agent and model output, checkpoints, and SQLite databases. Original execution records were left unchanged.
