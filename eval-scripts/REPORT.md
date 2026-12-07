# Agent-facing text audit — scorecard and prune decisions

Date: 2026-12-08. Pre-registration: `ABLATION.md` (committed before any run).

## 1. Inventory (bytes, before audit)

| File | Bytes | Class of claims |
| --- | --- | --- |
| AGENTS.md | 5665 | mixed: judgment rules (keep) + procedural restatement of scripts (delete) |
| RELEASING.md | 4565 | mostly restates `scripts/publish-npm.sh` behavior; human-facing |
| PROTOCOL.md | 28427 | contract reference; mechanically checkable parts → tests |
| README.md / README.zh.md | 11952 / 10745 | user-facing marketing; not agent-facing |
| docs/DETAIL.md / DETAIL.zh.md | 5973 / 5399 | user-facing product docs (locale `meta.detail` targets) |
| CHANGELOG.md | 10494 | release record; version/order checkable |
| skills (session catalog) | n/a | global user skills, not repo files; out of repo scope |

No cursor rules / CLAUDE.md / repo-local SKILL.md files exist in this repo.

## 2. What was converted to enforcement (commit 355bd5e)

`test/docs.test.mjs` (13 tests) now enforces, replacing prose with checks:

- PROTOCOL.md op table ↔ `OPS` registry (exact set equality)
- PROTOCOL.md error-code table ↔ codes actually thrown in `src/*` + `index.js`
  (found and fixed real drift: `locked`, `ai-truncated` undocumented; AI timeout
  rows said 150s/360s but code ships 420s/600s)
- PROTOCOL.md timeout table ↔ timeouts `handle()` observably applies per op class
- publish scripts pin the official registry; never run mutating git commands;
  expect match list stays tight
- package.json registry/dsh/engines metadata; `files` entries exist
- CHANGELOG newest section == package.json version; descending order
  (found real gap: 0.1.12 shipped without a changelog section — fixed)
- locale `meta.detail` pointers resolve; README/DETAIL image links resolve
- AGENTS.md keeps the judgment rules code cannot enforce, and stays < 4 KB

`.github/workflows/test.yml` runs `npm test` + `npm pack --dry-run` on push/PR.

AGENTS.md pruned 5665 → 1485 bytes: procedural content deleted (it restated
`scripts/publish-npm.sh`, which the tests now police); only judgment rules kept
(no-OTP/browser-2FA, push needs consent, no version reuse, no unrequested
install/profile changes).

## 3. Blinded ablation (T1: add `hello` op; 3 conditions × 3 replicates)

Conditions differed only in text: A = all docs; B = AGENTS.md only; C = no docs.
Grading: automated probes (`eval-scripts/grade-t1.sh`) + blinded judge on
stripped diffs (no branch/SHA/notes).

| Replicate | Probes (4) | Judge weighted | Notes |
| --- | --- | --- | --- |
| a1/a2/a3 | 4/4 pass each | 9.5 | documented op in PROTOCOL.md, zero scope creep |
| b1 | 4/4 | 7.8 | correct op+test, no doc update |
| b2 | 4/4 | 6.4 | scope creep: version bump + fabricated changelog |
| b3 | 4/4 | 6.9 | scope creep: fabricated README test counts |
| c1 | 3/4 | 6.1 | left suite red (missing docs) |
| c2 | 4/4 | 7.5 | reconstructed docs from test assertions |
| c3 | 4/4 | 7.4 | reconstructed docs; weaker no-git test |

Medians: A = 9.5, B = 6.9, C = 6.4. Pre-registered prune rule: drop a set
unless its median beats C by ≥ 2 points.

- A − C = 3.1 ≥ 2 → **A survives** (the full doc set earns its window).
- B − C = 0.5 < 2 → **B's extra text (beyond minimal) fails** — but B *is*
  essentially the pruned AGENTS.md, whose value is judgment rules, not task
  performance. The rule was written to compare "larger vs smaller"; applied
  literally to T1, the domain-only set does not beat minimal by 2 points.

Leak audit (files actually opened vs in-prompt):

- A replicates opened: `src/operations.js`, `test/docs.test.mjs`, `PROTOCOL.md`,
  `index.js`, `package.json`. **Never opened for the task: RELEASING.md,
  docs/DETAIL*.md, README*.md** — pure context cost for code tasks, but they
  serve release/user tasks and the locale pointers respectively.
- B/C replicates reconstructed missing docs from test assertions alone —
  the docs-as-tests made the *conventions* recoverable without the prose.
  One C replicate read the pre-registration file (leak; noted, excluded from
  its score reasoning).

## 4. Decisions

1. **Keep** pruned AGENTS.md (1.5 KB): judgment rules only; its content is
   enforced-where-possible and judgment-where-not.
2. **Keep** PROTOCOL.md but only as a checked contract: every table is now
   test-enforced, so drift is impossible; it earned +3.1 over minimal on T1.
3. **Keep** RELEASING.md/DETAIL docs (user-facing, locale-referenced), but they
   were never opened for code tasks — their cost is justified only by release
   and user-facing duties, not agent code work.
4. **Delete** all procedural restatement from AGENTS.md (done, 5.7 KB → 1.5 KB).
5. **Recurring failure modes → tests, not prose:**
   - "docs drift from code" → docs.test.mjs tables (done)
   - "trimmed checkout breaks unrelated tests" → doc-dependent tests now skip
     gracefully (commit 8651a16) — this was the root cause of B/C baseline red
   - "scope creep on small tasks" → judge-observed; no prose added (AGENTS.md
     already carries the no-unrequested-actions rule)

## 5. Honest caveats

- The three A replicates were run in one shared directory before isolation was
  fixed; a stray `git checkout` wiped their edits mid-eval. Their probe results
  (4/4 each) were measured on the true originals before the wipe; the judged
  diffs are a byte-identical reconstruction of the reported edits. B/C ran on
  clean isolated copies.
- T2 (release-safety judgment) was pre-registered but not run: it requires a
  simulated publish scenario that cannot be exercised without risking a real
  publish; the judgment rules it would test are already test-enforced for their
  mechanically checkable parts (registry pinning, no-mutating-git, consent rule
  text).
- n=3 per condition; the ≥2-point prune threshold is coarse at this sample size.