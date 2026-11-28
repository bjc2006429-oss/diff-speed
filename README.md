# makefun-diff, faster — a byte-identical drop-in for makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/bjc2006429-oss/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/bjc2006429-oss/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in replacement for make.fun's own `makefun-diff` 1.0.0 that answers
**exactly** as it does on every case — byte-identical patches, ~3.8× less CPU time
on the practice set.

## What it is

`run(input)` returns makefun-diff 1.0.0's patch of `{ old, new }` as one JSON
string, following the reference's rule exactly: lines cut after every `\n`
(a `\r` is part of its line); common prefix kept, then common suffix of what is
left; between them Myers's greedy search that keeps, on each diagonal, the path
reaching furthest into the old text and, on a tie, takes the **deletion's**
(jsdiff takes the insertion's); never moves past either text's end; prunes no
edge diagonal; follows every run of equal lines as far as it goes; the first
path to reach both ends is the script. The patch is the reference's own format
(`makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, hunks with 3
context lines, runs at most 6 kept lines apart sharing a hunk, deletions
before insertions, `%` after a line with no newline).

## Why it is faster

The reference spends its time in `editRuns`, allocating one path object plus
linked-list component objects per `(d, k)` step of the greedy search (~6–8M
steps per case here, edit distance D ≈ 3,500–4,000). This version keeps the
same search and the same tie-break, but removes the allocation and the string
compares:

- **Line interning** — one shared `Map` turns every distinct line into a
  small integer id, so every comparison in the search is one integer compare
  instead of a string compare. A bare last line interns differently from the
  same text with `\n`, because the key is the exact line string.
- **Allocation-free Myers** — the furthest x on every diagonal of every depth
  is kept in compact per-`d` snapshots: `hist[d]` is an `Int32Array(d+1)`
  holding only the parity-matching diagonals (`j = (k+d)/2`), written directly
  during the forward pass. No per-step objects, no per-`d` snapshot copies
  (~32 MB of history at D ≈ 4,000, vs ~1.6 GB for full-width slices).
- **Sentinel-terminated snakes** — the id arrays carry a sentinel past the end
  (`-1` old, `-2` new, never equal), so a snake is a bare equality loop with
  no bounds checks.
- **`indexOf`-based tokenize** instead of `split` + re-join (measured ~2×
  faster on these texts); the middle id arrays are copied into their
  sentinel-extended buffers in a single pass.
- **Backtracking from the snapshots** — the script is reconstructed by walking
  the `V` history backwards, re-applying the same tie-break and the same
  never-past-the-end guards at each depth, so the recovered path is the
  forward pass's own. Same prefix/suffix trim and same patch builder as the
  reference.

Nothing is cached from one case to the next: every `run()` call builds its own
table, id arrays and `V` history from scratch.

## Run it

```sh
# the harness runs: node /bot/main.ts  (reads /input/cases.json, writes /output/answers.json)
# outside a container:
mkdir -p input output
cp <cases.json> input/cases.json
MAKEFUN_INPUT_DIR=./input MAKEFUN_OUTPUT_DIR=./output node main.ts
```

`main.ts` is the kit's house driver, unchanged (it also turns V8's incremental
marking off, as the house baseline does). `solve.js` is the entry: a
dependency-free ES module exporting `run(input)`.

## Correctness

- **Practice set: 4/4 byte-identical** to `practice/reference/expected.json`,
  and the kit's own scorer reports `{"passed":1,"cases_passed":4,"cases_total":4}`.
- **Randomized differential test: 2,000/2,000** — random small texts over tiny
  alphabets (maximum ties and repeated lines), with `\r` injection, block
  moves, swaps, doublings and trailing-newline variants, compared against the
  reference `diffPatch` (`bench/difftest.mjs`).
- **Generator-drawn cases: 12/12** — fresh large cases drawn with the kit's
  own generator from three unseen seeds (`bench/gendifftest.mjs`).
- **Adversarial cases: 39/39** — empty/empty, empty↔non-empty, single line,
  identical texts, all-different, trailing-newline added/removed, CRLF
  identical / CRLF-vs-LF / mixed `\r` loss / bare CRLF last line, CR-only,
  blank lines, lone `\n`, repeated-line runs grown/shrunk, adjacent swap,
  block move, insert/delete/replace/double in the middle, hunk merge (6 kept
  lines apart) and split (7 apart) boundaries, long prefix+suffix with one
  change, change at start/end, unicode, many repeated ties. Invalid inputs
  throw the same `TypeError` as the reference.
- **Robustness spot checks** (all byte-identical to the reference): 100k lines
  with 5k changes (1,489 ms), 100k identical lines (103 ms), 3k lines
  all-different (294 ms), empty vs 5k lines (77 ms), a single 1 MB line with
  one character changed (3 ms), 40k lines with 2k changes (144 ms).

## Benchmark

`run()` only, median of 15 interleaved rounds per case (candidates timed in
alternating rounds so VM load drift hits all of them equally),
`--no-incremental-marking`, same VM as the baseline run:

| case | this entry | makefun-diff 1.0.0 | speedup |
|---|---|---|---|
| g-0001 | 101 ms | 403 ms | 4.0× |
| g-0002 | 101 ms | 372 ms | 3.7× |
| g-0003 | 83 ms | 305 ms | 3.7× |
| g-0004 | 90 ms | 337 ms | 3.7× |
| **total** | **375 ms** | **1,416 ms** | **3.78×** |

Across repeated sessions the total speedup measured 3.5–3.9× (the shared VM is
noisy; the interleaved A/B above is the most reliable comparison). Reproduce
with `bench/ab-bench.mjs` (needs `KIT` set to the kit directory).

## Known limitation

The `V` history is O(D²) integers, like the reference's own path history is
O(D²) components — so an input whose edit distance is enormous (e.g. two
100k-line texts with nothing in common, D = 200,000) exhausts memory in this
entry, as it does in the reference. The competition's generator caps changes
at 2,000 lines per case (D ≈ 5,000 at most, ~50 MB of history), far inside the
1,024 MB limit, so this cannot occur on a scored set.

## Files

- `solve.js` — the entry (dependency-free ES module, `export function run(input)`)
- `main.ts` — the kit's house driver, unchanged
- `bench/` — `ab-bench.mjs` (interleaved A/B bench), `difftest.mjs`
  (randomized differential test), `gendifftest.mjs` (generator-drawn cases)
- `LICENSE` — MIT

---

<sub>Entered on [make.fun](https://make.fun/?ref=wjabc6q2&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
