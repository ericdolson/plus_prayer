---
name: harvest-comments
description: >-
  Collect 🙏 prayer comments from the +Prayer social posts (YouTube, Instagram,
  Facebook, Threads) via the Zernio MCP and assign the commenters to the next
  daily list, updating the watermark. Use when the user says "collect comments
  for list N", "harvest comments for list N", "harvest 🙏 for list N", or "gather
  names for list N".
---

# Harvest 🙏 comments for a list

Collects genuine 🙏 participants since the last watermark and records them under
list **N** in `publishing/participants.json`.

## Read this for the full rules
- `publishing/CLAUDE.md` — "Comment aggregation pipeline" section.

## Steps
-1. **Sync with the cloud follow-up first.** The 7:10am cloud run
   (`publishing/cloud-followup.md`) pushes its `lists.json` commit to branch
   `claude/sleepy-rubin` (or `main`). Run:
   `git pull --ff-only && git fetch origin claude/sleepy-rubin && git merge --ff-only origin/claude/sleepy-rubin && git push origin main`
   (a missing branch just means no cloud commit to merge — carry on). If either
   merge won't fast-forward, stop and tell Eric.
0. **Finish any scheduled-ahead list first.** Lists are now scheduled the evening
   before for 7:00am Mountain, so the list that went live this morning usually still
   owes its follow-up (comments, website, archive). For each list in `lists.json`
   whose `published.scheduled_for` is in the past and whose youtube/facebook/instagram
   lack a `mechanic_id` in `published.comments`, run publish-list's **"Follow-up for
   a scheduled-ahead list"** for it before harvesting. Its finalize-comments
   checklist goes in this run's report. (Normally that's list N‑1.)
   If the cloud follow-up already did the comments (the `mechanic_id`s are there)
   but `publishing/videos/publish/<list>.mp4` is still on disk, only the archive is
   owed: run `scripts/publishing/archive_media.sh <list>` (Bash, `timeout: 600000`)
   and put its one-line result in the report. Also fill in any comment the cloud run
   reported it couldn't post (finalize-comments is idempotent, so just run it).
1. Read `publishing/participants.json`: `last_aggregated_at` (watermark),
   `brand_accounts`, `pending`, and `post_counts` (a map of
   `"<platform>:<postId>"` → the commentCount last seen for that post; absent or
   empty on the first run after this optimization landed).
2. `comments_list_inbox_comments` (min_comments >= 1), **paginating through every
   page**, to enumerate all commented posts across YouTube / Instagram / Facebook /
   Threads (TikTok is not queryable) with each post's **current `commentCount`**.
   Always do this enumeration in full — it's the cheap part (50 posts/page, a couple
   of calls) and it's how we detect which posts changed. Do NOT deep-fetch yet.

   **Every response must land on disk as a file — never retype post data into the
   analysis script.** A response of ~50+ posts exceeds the tool output limit and the
   harness auto-saves it; a short response comes back INLINE and would have to be
   hand-copied. Straight pagination always ends in a short inline tail page, so don't
   paginate straight through — use overlapping windows instead.

   **Overlapping-window recipe** (verified 2026-08-03 at ~111 posts; cursor built
   locally since 2026-08-30):
   1. `limit=100`, no cursor → **window A** (posts 1–100), auto-saved to a file.
   2. **Build the mid-point cursor from window A's own 50th row** — this listing's
      cursor is exactly `"<createdTime>_<accountId>_<id>"` of the row it sits after,
      so read row 50 out of the window A file and join those three fields. No second
      enumeration call.
   3. `limit=100` with THAT cursor → **window B** (posts 51–end), auto-saved so long
      as the tail is ≳50 posts.
   4. Merge A and B keyed by `"<platform>:<id>"`. The overlap is the safety net.

   Verified 2026-08-30: the constructed cursor returned a window B whose first 50
   rows were identical, in order, to window A's last 50 — and the same construction
   reproduces the `nextCursor` the server returns for that boundary. The old step 2
   (a throwaway `limit=50` call, taking its `nextCursor`) is the **fallback**: use it
   if the constructed cursor is ever rejected or the contiguity assert below fires.

   A third window's cursor comes from the **previous window's 50th row** the same
   way, which keeps every overlap at 50 posts.

   **Keep adding windows until one comes back with `hasMore: False`.** Don't plan
   for a fixed number of windows. Each next cursor comes from the previous window's
   50th row, so the overlaps stay at ≥25 posts even when pages come back short.

   **`limit` is clamped server-side to 100 — and pages can come back shorter.**
   Asking for 200 silently returns 100 with `hasMore: true`, so it LOOKS like one
   call got everything. Never assume it did. On 2026-11-06 (List 69, 221 posts)
   `limit=100` returned only 75, 75, 85 and 71 rows across four windows, with
   `hasMore: true` on the first three. Trust `hasMore`, not the row count.

   **Merge and assert with the committed script — do not hand-roll it each run:**

   ```
   python3 scripts/publishing/merge_harvest_windows.py <windowA> <windowB> [<windowC> ...] \
       --out <scratchpad dir>
   ```
   (or `npm run harvest-merge -- ...` from `scripts/`). Pass the auto-saved window
   files **in page order**. It writes `merged.json` and `fetchlist.json` into `--out`
   and prints the deep-fetch decision, reading `post_counts` from
   `publishing/participants.json` itself.

   It asserts the four properties that have each silently hidden posts before, and
   **exits non-zero** if any fails — a failed assert means the enumeration may be
   incomplete, so do NOT deep-fetch or advance the watermark on it; fix the windows
   and re-run:
   - `meta.accountsFailed == 0` on every window — a failed account shrinks the
     enumeration without any error surfacing;
   - the LAST window has `pagination.hasMore == False` — otherwise the tail was never
     reached (this is what caught the limit=200 clamp);
   - each consecutive pair of windows is CONTIGUOUS — the later window's first post
     must appear in the earlier one, and from there the earlier window's tail must
     match the later window's head row-for-row, in order, with every overlapping row
     agreeing on `commentCount`. This is the check that makes the locally-built
     cursor safe: a cursor landing anywhere but the intended boundary breaks the
     alignment instead of silently skipping posts;
   - no duplicate `"<platform>:<id>"` inside a single window.

   When the tail is too small for one window, add another overlapping window rather
   than accepting an inline page (a short tail page comes back INLINE) — the script
   takes any number of windows, so that is one more path argument, not a code change.
   Page composition shifts every run as new posts push old ones down, so nothing may
   depend on a given window's contents being stable.

3. Deep-fetch with `comments_get_inbox_post_comments` (`post_id` + `account_id`).
   **The script already made this decision** — `fetchlist.json` holds the rows to
   fetch as `[key, accountId, postId, platform]`. The rules it applies, kept here
   because they explain the why: deep-fetch a post if **any** of these is true:
   - it belongs to one of the **two most-recently-published lists** — the current
     live list (`N-1`) and the just-retired list (`N-2`), identified by the
     `List <number>` token in the post `content`. This is the always-check floor:
     real 🙏s land within a day or two, on the current or just-retired post, and the
     brand's "List N-1 is retired — but a 🙏 here still counts" comment lands there
     too (it's brand `isOwner:true`, so the step-4 filter drops it — but only if the
     post was actually fetched); OR
   - it is **new** — no entry for `"<platform>:<postId>"` in `post_counts`; OR
   - its current `commentCount` **differs** (higher OR lower) from the stored
     `post_counts` value.

   **Skip** every other post: an unchanged count that isn't in the floor means no
   new comment arrived (a real 🙏 would have bumped the count). This is what keeps
   the harvest from growing with the number of lists.

   **A deep-fetch that ERRORS is not "no comments."** `comments_get_inbox_post_comments`
   returns transient failures — `[500] Failed to fetch comments` on an Instagram post,
   2026-08-03, which succeeded on an immediate retry. Retry a failed post once or
   twice. If it still fails, **STOP**: report that post as unharvested and do NOT
   advance `last_aggregated_at`. Letting an error fall through to "0 comments found"
   drops a real participant and then moves the watermark past them, so the next run
   can never recover it.
4. Among the comments on the deep-fetched posts, keep one only if ALL of these hold:
   - the message contains 🙏 (U+1F64F), allowing a trailing skin-tone modifier
     (🙏🏻 🙏🏼 🙏🏽 🙏🏾 🙏🏿);
   - `createdTime` > watermark (filter by COMMENT time, not post time — a 🙏 on an
     old post today still counts);
   - it is NOT from a brand account: `isOwner` is false AND `from.id` is not in
     `brand_accounts`. (The pinned CTA, the close-out copy, and any 🙏 from an owner
     account are all brand — exclude them.)
   - dedupe by `from.id`, per platform (IDs aren't comparable across platforms).
5. Append survivors to `pending["N"]` (create the key if absent), each as
   `{platform, handle, id, at, comment_url}`.
6. Update state and commit `participants.json`:
   - Set `post_counts["<platform>:<postId>"]` = the current `commentCount` for
     **every post the enumeration returned in step 2** — not just the ones you
     deep-fetched — so the next run's delta compares against the latest counts.
     (Skipping this on unfetched posts would make brand-only count changes re-trigger
     a fetch forever.)
   - Advance `last_aggregated_at` to the harvest time (now, UTC).
   - Write it (commit happens in step 7, together with `lists.json`).
7. **Create list N's entry in `publishing/lists.json`** so Eric doesn't have to paste
   the template by hand. Copy the top-level `template` object verbatim into `lists`
   under the key `"N"` (a string), placed **first** in `lists` so the newest stays at
   the top. Don't fill anything in and don't add `date` or `published` — Eric fills
   `soul_count`, `notes`, `video_url`, `thumbnail_url` before publish, and
   `publish-list` writes the rest.
   - If `lists["N"]` already exists, leave it untouched (never overwrite Eric's prep)
     and say so in the report.
   - The file round-trips cleanly through `json.dumps(indent=2, ensure_ascii=False)`
     plus a trailing newline, so do it with a script rather than a hand edit:
     ```
     python3 - N <<'EOF'
     import json, sys, copy
     n, p = sys.argv[1], 'publishing/lists.json'
     d = json.load(open(p))
     if n in d['lists']:
         print(f'lists["{n}"] already exists; left as is')
     else:
         d['lists'] = {n: copy.deepcopy(d['template']), **d['lists']}
         open(p, 'w').write(json.dumps(d, indent=2, ensure_ascii=False) + '\n')
         print(f'created lists["{n}"] from template')
     EOF
     ```
   - Commit `participants.json` and `lists.json` together (e.g. `List N: harvest
     comments, add lists.json entry`). If step 9's TikTok confirmation also edits
     `lists.json`, that goes in its own later commit.
8. Report the count of new participants (often 0 so far) and who they are, plus how
   many posts were deep-fetched vs skipped (so the speedup is visible), and whether
   `lists["N"]` was created or already existed.
9. **Confirm yesterday's TikTok and put its link on the website.** For every list
   whose `published.platforms.tiktok.status` is `unconfirmed`, resolve it with
   `analytics_get_analytics` exactly as `publish-list` describes ("A TikTok `success`
   is not proof of publication"): on a match write `status: "published"`,
   `platform_post_id`, and `platform_post_url` into `lists.json`; still absent after
   more than a day → `failed`, and say so in the report. Then invoke the
   `update-website` skill for each list that just got confirmed, so its TikTok link
   reaches the live site (the skill merges and publishes).

## Notes
- Current `brand_accounts`: youtube [`UCwVcRTUGUg_C3eQbA93wk3g`,
  `UCD_ExEbqKc3cM7xEy3-6uDA`], instagram [`17841441277607712`], facebook
  [`1033072079891934`]. Add any new brand/secondary account you catch posting the CTA.
- When list N is actually assembled/printed, clear `pending["N"]`.
- TikTok comments aren't queryable. Threads comment retrieval does work (confirmed
  2026-07-11) — some Threads comment `from` objects omit `id` entirely, so lean on
  `isOwner` for the brand-comment filter there rather than assuming `from.id` is
  always present.

## The count-delta optimization (why the deep-fetch is bounded)
Deep-fetching every post every harvest grew with the list count and always returned
brand-only comments (every observed real 🙏 has landed within ~1–2 days on the
current or just-retired post). So the harvest now enumerates all posts cheaply for
their `commentCount`, but only deep-fetches posts that (a) are the two most-recent
lists, (b) are new, or (c) changed count since last run. `post_counts` in
`participants.json` is the per-post `commentCount` history that makes (c) possible.

- **`post_counts` shape:** `{ "<platform>:<postId>": <int commentCount>, ... }` keyed
  by the platform-native post id from the enumeration (e.g. `"youtube:9AnJJhSlnCE"`,
  `"facebook:1033072079891934_122126039684983291"`), NOT the Zernio `_id`.
- **First run after this landed:** `post_counts` is empty, so every post counts as
  "new" and is deep-fetched once — this seeds the map. Steady state after that is a
  couple of enumeration calls plus a deep-fetch only for the recent lists and
  anything that actually changed.
- **Accepted blind spot:** a new participant 🙏 on an *old* post (outside the
  two-list floor) arriving in the same interval as a comment deletion on that same
  post can net to no count change and be missed. Vanishingly rare at this volume and
  with a curated list; the floor always covers the posts where activity actually
  happens. If the mechanic ever moves to current-list-only (the app's model), this
  whole per-post sweep collapses to just the floor.
- Counts can legitimately move from brand activity (finalize-comments deletes the old
  mechanic and posts the retirement notice on the just-retired post, and seeds a new
  mechanic on the current post). Those posts are in the floor, so they're fetched and
  filtered regardless — no participant is missed by that churn.
