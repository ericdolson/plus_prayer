# Cloud morning follow-up (Zernio v2)

Runbook for the cloud scheduled task that runs at 7:10am Mountain, after a list
scheduled the evening before has gone live at 7:00. It does publish-list's
"Follow-up for a scheduled-ahead list" **minus the archive step** (the raw files are
on Eric's Mac; the evening session archives them).

The local skills (`.claude/skills/*`) are written for the **v1** Zernio MCP. This
cloud agent has the **v2** Zernio connector instead. Read the skills for the logic
and the locked copy; use the v2 tool mapping below for every Zernio call. Never
improvise a tool name — if one is missing, `search_operations` then `call_operation`.

## Read first
- `.claude/skills/publish-list/SKILL.md` — "Follow-up for a scheduled-ahead list",
  "Auto-finalize wake cycle", "Handling a failed platform".
- `.claude/skills/finalize-comments/SKILL.md` — Halves A and B, the locked comment
  copy, the `lists.json` comments model, the manual checklist.
- `.claude/skills/update-website/SKILL.md` — the Framer steps (the Framer connector
  works the same in the cloud).

## Which list
Read `publishing/lists.json`. Candidates: every list whose
`published.scheduled_for` is in the past and that lacks a `mechanic_id` for any of
youtube / facebook / instagram in `published.comments`. Normally exactly one (the
list that went live at 7:00). None → report "nothing to do" and stop without
committing.

## v2 tool mapping (verified 2026-12-18 against mcp.zernio.com/v2/mcp)
Post ids, account ids and comment ids are the same values as v1.

| v1 (skills say) | v2 (use this) |
|---|---|
| `posts_get` / `posts_get_post` | `get_post` `{postId}` — returns `platforms[0].status`, `platformPostId`, `platformPostUrl` |
| `logs_list_logs` | `call_operation` `listPostLogs` `{postId}` |
| `posts_retry` | `create_post_retry` `{postId, body:{platforms:[{platform, accountId}]}}` |
| `comments_get_inbox_post_comments` | `list_post_comments` `{accountId, postId}` |
| `comments_reply_to_inbox_post` (top-level) | `call_operation` `createComment` `{body:{accountId, postId, text}}` |
| `comments_delete_inbox_comment` | `call_operation` `deleteComment` `{commentId}` |
| `analytics_get_analytics` (TikTok confirm) | not needed — see TikTok below |

**Comment ids.** v2 addresses a comment by a composite id
`{accountId}:{platformPostId}:{platformCommentId}`. `lists.json` stores the bare
platform comment id (`mechanic_id`, `prayer_id`, `retired_id`) — keep storing it that
way, because the local v1 skills read it.
- To delete a logged mechanic: `list_post_comments` on that post, find the row whose
  `platformCommentId` equals the stored `mechanic_id`, and pass that row's `id` to
  `deleteComment`. Don't build the composite by hand (Facebook's middle part is not
  the stored video id). Not found → it is already gone; treat as deleted.
- After `createComment`, store the platform comment id from the response (the
  `platformCommentId`, or the last `:`-separated part of `id`). If the response
  doesn't make it clear, `list_post_comments` and take the brand-owned
  (`from.isOwner: true`) row with the exact text you just posted.

**Idempotency.** Before any `createComment`, `list_post_comments` the post: if a
brand-owned comment with the exact same text already exists, log its id instead of
posting again. This makes a re-run (or a retry after a timeout) safe.

**TikTok.** v2 `get_post` returns the real TikTok video: a **numeric**
`platformPostId` plus `platformPostUrl` means confirmed — write `status:
"published"`, `platform_post_id`, `platform_post_url`. A `v_pub_url~…` handle or no
id means unconfirmed — leave it `unconfirmed` for the evening harvest.

## Steps
1. **Sweep all five** with `get_post`. For each platform reading `published`, write
   `platform_post_id` and `platform_post_url` into
   `lists["N"].published.platforms[<platform>]` (TikTok per the rule above). If a
   platform is still in flight (`scheduled`/`pending`/`publishing`), wait 3 minutes
   (`sleep 180`) and sweep again, up to 4 sweeps total (~+20 min); after that,
   report it as still not published.
2. **Failed platform:** get the reason from `listPostLogs`, record `status:
   "failed"` + `error` per publish-list "Handling a failed platform", wait (15 min
   for TikTok's `Daily active user quota reached.`, else 3 min), re-read the logs, and
   only if there's still no success, `create_post_retry` once. One retry per platform
   per list, ever. Confirm the outcome from `get_post` / `listPostLogs`.
3. **Finalize comments** — finalize-comments Halves A and B for each of youtube /
   facebook / instagram whose list-N post is `published` (Half A acts on list N‑1's
   posts). Same order: mechanic, then the 🙏🏻 prayer; same locked copy; write the
   same `lists.json` fields. Never delete a `prayer_id`. Threads and TikTok are never
   commented on (they go on the manual checklist).
   - **If `createComment` errors on a platform** (v2's docs list Instagram top-level
     comments as unsupported, but they worked on the first run, List 101, 2026-12-19): do NOT retry with a
     different tool. Leave that platform's fields unwritten, put the verbatim error
     in the report, and move on — the evening session's v1 run fills it in.
4. **Commit and push** `publishing/lists.json`:
   `List N: cloud follow-up (record links, finalize comments)`.
   The cloud session may only push to its own branch, **`claude/sleepy-rubin`**
   (the evening session merges it into `main`). So:
   - **Before editing anything** (do this at the very start of the run, not here):
     `git fetch origin claude/sleepy-rubin`; if it exists and has commits `main`
     lacks, `git merge --ff-only origin/claude/sleepy-rubin` so you start from the
     newest `lists.json` (a merge that won't fast-forward → stop and report).
   - Push: try `git push origin HEAD:main` once; if refused, `git push origin
     HEAD:claude/sleepy-rubin`. Report which one landed. Never force-push.
5. **Website** — run update-website for N (build the payload with
   `scripts/publishing/framer_payload.py`, exec `framer_upsert_lists.js` through the
   Framer connector, `hidden` must be empty, merge to main, publish). Only after step
   4 so `lists.json` on GitHub matches the site.
6. **Do NOT** run `archive_media.sh`, upload media, schedule or create posts, or touch
   `participants.json`.

## Report (the run's final message)
1. One line per platform: live / still publishing / failed (with error and retry
   status). TikTok: confirmed with id, or unconfirmed.
2. `Finalized: …` line and any comment errors.
3. Website line (version published, or why not).
4. The finalize-comments manual checklist for N / N‑1, filled in, verbatim.
5. "Archive: left for the evening session."
