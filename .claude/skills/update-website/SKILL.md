---
name: update-website
description: >-
  Add or update a +Prayer list on the Framer website CMS (the Lists and List
  Socials collections) from publishing/lists.json, merge it to main, and publish
  the site. Runs automatically at the end of publish-list and after
  harvest-comments confirms a TikTok post. Use when the user says "update the
  website for list N", "add list N to the site", "sync list N to Framer", or
  "run update-website N".
---

# Update the website for a list

Writes list **N** into the Framer CMS so it appears on the site's `/lists` pages:
one **Lists** entry (number, souls, count, date, wax colour) and one **List
Socials** entry per platform with that post's link. Reads everything from
`publishing/lists.json` — no Zernio calls.

**Update, merge and publish in one go — no review stop.** Eric asked for the
whole thing to run unattended (2026-10-19). The site's list pages
sort by the Date field, so creation order doesn't matter.

## Inputs
- **N** — one or more list numbers.

## Steps
1. **Links must already be in `lists.json`.** Each platform's link is
   `lists["N"].published.platforms[<platform>].platform_post_url`. `publish-list`'s
   wake cycle records them; a platform without one is simply left off the site
   for now. A TikTok gets its link only once confirmed (see `publish-list`, "A
   TikTok `success` is not proof of publication") — so on publish day TikTok is
   normally missing, and `harvest-comments` fills it in the next day.
2. **Connect to Framer** with the Framer MCP (the `claude.ai Framer` connector —
   it replaces the old `npx @framer/agent` CLI; do not run that or load its
   `framer` skill):
   `open_project` with `projectId` =
   `https://framer.com/projects/Prayer--n77pREAxtAWSyaVQ3vqv-7J2u6`. It returns a
   session handle; pass it to every `exec` call in this conversation. If a call
   reports the session unknown or expired, call `open_project` again and retry.
3. **Build the program:**
   ```
   python3 scripts/publishing/framer_payload.py N --out <scratchpad>/framer_payload.json
   { printf 'const ROWS = '; cat <scratchpad>/framer_payload.json; printf ';\n'; \
     cat scripts/publishing/framer_upsert_lists.js; } > <scratchpad>/framer_program.js
   ```
   The payload step prints one line per list, including any platform with no link
   yet. `exec` has no filesystem, so the payload is inlined into the program text.
4. **Write to Framer:** read `<scratchpad>/framer_program.js` and pass its full
   text as `exec`'s `program`. It is idempotent — matches the list by number and
   each link by platform, creates what's missing, updates what changed, deletes
   nothing. Re-running is always safe. It returns `{report, changes, created,
   hidden, branch}`:
   - `report` — one line per list, for step 7.
   - `hidden` must be empty. Framer creates CMS items with `visible: false`
     (List 80, 2026-11-21) and the program patches each new one to visible; any id
     left here would be missing from the site — patch it with
     `tree.patch(id, {visible: true})` before merging.
   - `changes: 0` means nothing was written and no branch was made.
5. **Merge.** Framer puts the first edit of a session on a new branch (the `exec`
   result's `branchChange`). Merge it straight into main:
   ```js
   const { tree } = api
   const merged = await tree.mergeBranch();
   return { merged, active: tree.getActiveBranch() };
   ```
   `active.id` must read `main` afterwards. If step 4 changed nothing, there is
   nothing to merge — go on to publishing only if main has unpublished changes
   (`api.publishing.status().changesCount > 0`), otherwise stop here.
6. **Publish** from main, in one `exec`:
   ```js
   const s = await api.publishing.status();
   if (s.status !== "ready" || s.errors.length) return { blocked: s };
   const r = await api.publishing.publish();
   const out = { target: r.target, version: r.version, urls: r.urls, warnings: s.warnings, changesCount: s.changesCount };
   if (r.target === "staging") { const d = await api.publishing.deployToProduction(r.version.id); out.deployed = { target: d.target, urls: d.urls }; }
   return out;
   ```
   If it returns `blocked`, do NOT publish: report the errors and leave the change
   merged on main for Eric. A staging-only publish is promoted to production by
   the same program.
7. **Report** in one line: what was created or changed, any platform with no link
   yet, and that the site is published (or why it isn't).

## How the fields are filled
| CMS field | source |
|-----------|--------|
| Slug | N |
| Souls count | `soul_count` |
| Intentions count | `intention_count`, only when > 0 |
| Count | souls + intentions |
| Date | the list's `date`, midnight UTC |
| Wax Color | weekday of `date`, per the rotation in `ritual/CLAUDE.md` (Friday's Antique Brass is "Orange" in the CMS) |
| List Socials → Deep Link | `platform_post_url`; YouTube is rewritten to `/shorts/<id>` and Facebook to `/reel/<id>`, matching the existing entries |

## Gotchas
- **The wax colour is derived, not recorded.** A list published after midnight UTC
  but on the previous US evening can get the wrong date: List 24 went out 05:02Z on
  2026-07-27 and was recorded as 7/27 (Monday's Blue) until it was corrected to
  2026-07-26 (Sunday's Gold) on 2026-10-19. Since then `publish-list` records the
  US Mountain date, which prevents this. If a list's date is ever off, fix `date`
  in `lists.json` and re-run — the step updates the existing entry.
- The collection, field and platform ids are hard-coded at the top of
  `framer_upsert_lists.js`. CMS fields are addressed by variable id
  (`$control__<id>`), not by name. If the CMS is restructured in Framer, re-read
  them (`tree.get("<collection id>").variables` gives each field's id, name and
  type) and update the script.
