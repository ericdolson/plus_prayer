// @step Upserting +Prayer lists into the CMS
// Upsert +Prayer lists into the Framer CMS (Lists + List Socials collections).
// Runs as a Framer MCP `exec` program. exec has no filesystem, so the payload is
// inlined: prepend a line defining ROWS (the JSON framer_payload.py wrote) and pass
// the whole text as `program`:
//
//   { printf 'const ROWS = '; cat <payload.json>; printf ';\n'; \
//     cat scripts/publishing/framer_upsert_lists.js; } > <scratchpad>/framer_program.js
//
// Idempotent: a list is matched by slug (its number) and a link by (list, platform).
// Missing entries are created, changed values are updated, nothing is deleted.
// New lists are placed directly above the next-lower list number, so the
// collection stays in descending order. New items are created hidden by Framer,
// so every item this program creates is patched to visible.

const { tree } = api;

const LISTS = "ECDTh2hoB";
const LIST_SOCIALS = "N1Iy6Nn6Y";
// Field (variable) ids, read from tree.get(<collection>).variables.
const F = {
  slug: "$control__rmzqz4vrS",
  wax: "$control__xQxfVZsUv",
  count: "$control__u9JyCtwY7",
  souls: "$control__yQrpPt4F0",
  intentions: "$control__DvcfLOpk7",
  date: "$control__KG3TAdifG",
  timestamp: "$control__MTOEaY86I",
  list: "$control__mwZZKF0Ld",
  social: "$control__GSGWyno2V",
  link: "$control__OKTGULxVY",
};
const WAX = { Red: "NoLnuZfeH", Orange: "To0bQewMx", Purple: "doPUMh4iV", Green: "kRBFTbrOw", Brown: "MyoDU4Nhe", Blue: "pOrL1NijW", Gold: "UD8DPbufa" };
const SOCIAL = { instagram: "hwLZTaRr_", youtube: "gvVghrCTU", facebook: "v5goi_ka9", tiktok: "vqE1mUPFt", threads: "B6VltCzDz" };
const PLATFORM_ORDER = ["threads", "tiktok", "facebook", "youtube", "instagram"];

const report = [];
const created = [];
let changes = 0;

for (const row of [...ROWS].sort((a, b) => a.n - b.n)) {
  const lists = tree.get(LISTS).children ?? [];
  const socials = tree.get(LIST_SOCIALS).children ?? [];

  const fields = {
    [F.slug]: String(row.n),
    [F.souls]: row.souls,
    [F.count]: row.souls + row.intentions,
    [F.intentions]: row.intentions || 0,
    [F.date]: `${row.date}T00:00:00.000Z`,
    [F.wax]: WAX[row.wax],
  };

  let listId;
  let status;
  const existing = lists.find((l) => String(l[F.slug]) === String(row.n));
  if (existing) {
    listId = existing.id;
    const changed = Object.fromEntries(Object.entries(fields).filter(([k, v]) => String(existing[k] ?? "") !== String(v)));
    if (Object.keys(changed).length) {
      tree.patch(listId, changed);
      changes++;
      status = `updated (${Object.keys(changed).length} fields)`;
    } else status = "unchanged";
  } else {
    let index = lists.findIndex((l) => Number(l[F.slug]) < row.n);
    if (index < 0) index = lists.length;
    const item = tree.insert("CollectionItemNode", `list-${row.n}`, { parent: LISTS, index, ...fields, [F.timestamp]: 0 });
    listId = item.id;
    created.push(listId);
    changes++;
    status = "created";
  }

  const added = [], updated = [], missing = [];
  for (const platform of PLATFORM_ORDER) {
    const url = row.urls[platform];
    if (!url) { missing.push(platform); continue; }
    const link = socials.find((s) => s[F.list] === listId && s[F.social] === SOCIAL[platform]);
    if (link) {
      if (link[F.link] !== url) {
        tree.patch(link.id, { [F.link]: url });
        changes++;
        updated.push(platform);
      }
    } else {
      const s = tree.insert("CollectionItemNode", `s${row.n}-${platform}`, {
        parent: LIST_SOCIALS, index: 0, [F.list]: listId, [F.social]: SOCIAL[platform], [F.link]: url,
      });
      created.push(s.id);
      changes++;
      added.push(platform);
    }
  }

  report.push(`List ${row.n}: ${status}`
    + (added.length ? ` · links added: ${added.join(", ")}` : "")
    + (updated.length ? ` · links changed: ${updated.join(", ")}` : "")
    + (missing.length ? ` · no link yet: ${missing.join(", ")}` : ""));
}

for (const id of created) tree.patch(id, { visible: true });
const hidden = tree.getNodes(created).filter((n) => n.visible === false).map((n) => n.id);

return { report: report.join("\n"), changes, created, hidden, branch: tree.getActiveBranch() };
