# Presence & Live Counts

_Last updated: 2026-11-15_

## DECIDED
- **Live state lives on Realtime Database, not SQL Connect.** RTDB is
  bandwidth-billed (right for high-churn data); SQL Connect subscription fan-out
  billing is the least-proven surface.
- **"Praying now" presence** = anyone currently in prayer. Not tied to the global
  list. Uses RTDB `onDisconnect()` for crash-proof cleanup; a low-frequency
  reconciliation job is the backstop.
- **Live prayer count for the current list** mirrored to RTDB from server side;
  clients subscribe to RTDB. Settle-on-close freezes it into Postgres.
- **All global/aggregated state is server-written.** Clients write only their own
  presence node (validated by `database.rules.json`).

## DECIDED (2026-10-18)
- **One number for any prayer** (with or without the list). Shown in the
  in-prayer footer ("with 212 others") and as a quiet line on the main screen.
- **Count only, never who** — outside future private groups.
- **Low-scale fallback:** show the live count when ≥ 10; otherwise a window
  ("38 prayed in the last hour"). Fall further back (e.g. "prayed today") or hide
  rather than ever showing 0. (Exact ladder PROPOSED below.)
- **Throttled public counter:** clients never subscribe to raw presence.
  `/presence/{uid}` nodes (with `onDisconnect`) are private; a server process
  aggregates them and writes ONE small public node on a fixed cadence (~5s),
  together with the last-hour prayer count. Clients subscribe only to that node.
  RTDB is the home for it (cheap for tiny payloads; bandwidth-billed).

## PROPOSED
- Public node `/stats/live = { prayingNow, prayedLastHour, prayedToday, updatedAt }`.
- Cadence mechanics: Cloud Scheduler can't go below 1 minute, so use an
  event-driven publisher (presence write → update private counter → republish
  the public node if ≥5s since the last publish) plus a 1-minute scheduled
  job that catches trailing changes and reconciles drift.
- Clients subscribe only while foregrounded (cost scales with open clients ×
  update rate). Revisit cadence at scale.
- Display ladder: prayingNow ≥ 10 → live; else prayedLastHour ≥ 10 → last hour;
  else prayedToday ≥ 10 → today; else hide the line.

## PROPOSED (2026-11-15): batch with a named Cloud Task (from Plank Hero)
Plank Hero built the same throttled counter a better way; consider switching.
Today's publisher throttles on the leading edge (publish, then skip changes for
5 s), so a change inside that gap waits for the 1-minute reconcile: up to ~60 s
stale. And `updatedAt` changes on every publish, so every publish is pushed to
every client even when the numbers didn't change.
- **Pattern:** each presence write asks for ONE recount at the end of its 5 s
  window: a Cloud Task (`onTaskDispatched`) whose name is the window
  (`recount-<hash>-<floor(now/5000)>`), scheduled at window end + 1 s. Later
  asks in the same window are refused as duplicates (409, ignored). The task
  reads `/presence` fresh, so every change is counted within ~5 s, never 60.
- **Safe by construction:** the asking trigger runs after the write is saved,
  and a task never runs before its window ends, so a refused duplicate is
  always covered. The trigger has `retry: true`; the queue retries the task and
  runs one at a time (`maxConcurrentDispatches: 1`), so an older read never
  overwrites a newer one.
- **Write only what changed** (no `updatedAt`), so unchanged numbers cost no
  fan-out. The 1-minute reconcile can drop to a 10-minute backstop that just
  asks for a recount through the same queue.
- **Cost:** about $0 when quiet and $0 to $2 a month even if it recounted every
  5 s all month, against $7 to $58 for an always-on loop.
- Reference: Plank Hero `backend/functions/src/presence.ts` and `index.ts`.

## DEFERRED
- Presence inside private groups (would show WHO, since groups are non-anonymous).
