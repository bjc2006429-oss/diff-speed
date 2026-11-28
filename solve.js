// Fast drop-in for makefun-diff 1.0.0 (Claude Opus 5.5 draft, bugs fixed on review,
// plus a single-copy sentinel extension).
// Strategy: intern lines to integer IDs via ONE shared Map (so old/new IDs are
// comparable), Myers greedy search on Int32Array V-buffers with compact per-d
// snapshots (d+1 parity-packed ints each) for backtracking, no per-step allocation, same
// tie-break (deletion wins), same prefix/suffix trim, same patch builder.
export function run(input) {
  return diffPatch(input);
}

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

function tokenize(text) {
  const lines = [];
  let start = 0;
  let idx;
  while ((idx = text.indexOf('\n', start)) !== -1) {
    lines.push(text.substring(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.substring(start));
  return lines;
}

// Intern BOTH texts through one Map: the same line string (including its
// trailing "\n", or its absence) gets the same id in old and new.
function internLines(aLines, bLines) {
  const map = new Map();
  const aIds = new Int32Array(aLines.length);
  const bIds = new Int32Array(bLines.length);
  let id = 0;
  for (let i = 0; i < aLines.length; i++) {
    const line = aLines[i];
    let lid = map.get(line);
    if (lid === undefined) {
      lid = id++;
      map.set(line, lid);
    }
    aIds[i] = lid;
  }
  for (let i = 0; i < bLines.length; i++) {
    const line = bLines[i];
    let lid = map.get(line);
    if (lid === undefined) {
      lid = id++;
      map.set(line, lid);
    }
    bIds[i] = lid;
  }
  return [aIds, bIds];
}

// Myers greedy search over integer ids. x counts are "# old lines consumed"
// (0-based count, so the reference's oldPos+1). A stored value of -1 means
// "no path on that diagonal". hist[d] is an Int32Array of length d+1 holding
// only the parity-matching diagonals: hist[d][j] is the post-snake x-count on
// diagonal k = 2j - d after d edits, j = (k+d)/2. The id arrays carry a
// sentinel past the end (-1 old, -2 new, never equal), so a snake is a bare
// equality loop with no bounds checks.
function editRuns(oldIds, newIds) {
  const oldLen = oldIds.length - 1; // ids include the sentinel slot
  const newLen = newIds.length - 1;
  const maxEdit = oldLen + newLen;
  const hist = new Array(maxEdit + 1);

  // d = 0: the initial snake from (0,0).
  let x = 0;
  let y = 0;
  while (oldIds[x] === newIds[y]) {
    x++;
    y++;
  }
  const h0 = new Int32Array(1);
  h0[0] = x;
  hist[0] = h0;
  if (x >= oldLen && y >= newLen) {
    return [{ kind: KEEP, count: oldLen }];
  }

  for (let d = 1; d <= maxEdit; d++) {
    const prev = hist[d - 1];
    const cur = new Int32Array(d + 1);
    hist[d] = cur;
    // k = -d..d step 2, j = (k+d)/2 runs 0..d. Deletion source is prev[j-1]
    // (diagonal k-1), insertion source is prev[j] (diagonal k+1).
    for (let k = -d, j = 0; k <= d; k += 2, j++) {
      // Deletion candidate: one old line past the (d-1)-point on k-1.
      // Valid only if a path exists there (xp >= 0) and an old line
      // remains to delete (xp < oldLen).
      let byDel = -1;
      if (j > 0) {
        const xp = prev[j - 1];
        if (xp >= 0 && xp < oldLen) byDel = xp + 1;
      }
      // Insertion candidate: one new line past the (d-1)-point on k+1.
      // Valid only if a path exists there and the new line it consumes
      // exists (xp - k <= newLen, i.e. the reference's
      // addPath.oldPos - k < newLen in count terms).
      let byIns = -1;
      if (j < d) {
        const xp = prev[j];
        if (xp >= 0 && xp - k <= newLen) byIns = xp;
      }
      if (byDel < 0 && byIns < 0) {
        cur[j] = -1;
        continue;
      }
      // Tie goes to the deletion (byDel >= byIns picks deletion).
      let xn = byDel >= byIns ? byDel : byIns;
      let yn = xn - k;
      while (oldIds[xn] === newIds[yn]) {
        xn++;
        yn++;
      }
      cur[j] = xn;
      if (xn >= oldLen && yn >= newLen) {
        return backtrack(d, hist, oldIds, newIds, oldLen, newLen);
      }
    }
  }

  throw new Error('makefun-diff: search failed');
}

// Walk back from (oldLen, newLen) at d = finalD. At each step recompute the
// two candidates from hist[d-1] exactly as the forward pass did, so the
// chosen edit and the pre-snake point (xPre, yPre) are the forward pass's
// own; the snake is x - xPre kept lines, then the single edit.
function backtrack(finalD, hist, oldIds, newIds, oldLen, newLen) {
  // Reversed ops: [0=KEEP, 1=DELETE, 2=INSERT, count]. Single edits count 1.
  const rev = [];
  let x = oldLen;
  let y = newLen;
  for (let d = finalD; d > 0; d--) {
    const k = x - y;
    const prev = hist[d - 1];
    const j = (k + d) >> 1; // index of diagonal k in hist[d]; sources prev[j-1], prev[j]
    let byDel = -1;
    if (j > 0) {
      const xp = prev[j - 1];
      if (xp >= 0 && xp < oldLen) byDel = xp + 1;
    }
    let byIns = -1;
    if (j < d) {
      const xp = prev[j];
      if (xp >= 0 && xp - k <= newLen) byIns = xp;
    }
    if (byDel < 0 && byIns < 0) {
      throw new Error('makefun-diff: backtrack found no predecessor');
    }
    let xPre;
    let isDel;
    if (byDel >= byIns) {
      xPre = byDel;
      isDel = true;
    } else {
      xPre = byIns;
      isDel = false;
    }
    const yPre = xPre - k;
    const snake = x - xPre;
    if (snake > 0) rev.push([0, snake]);
    if (isDel) {
      rev.push([1, 1]);
      x = xPre - 1;
      y = yPre;
    } else {
      rev.push([2, 1]);
      x = xPre;
      y = yPre - 1;
    }
  }
  if (x > 0) rev.push([0, x]);

  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const kind = rev[i][0] === 0 ? KEEP : rev[i][0] === 1 ? DELETE : INSERT;
    const count = rev[i][1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }

  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  const [aIds, bIds] = internLines(a, b);

  // Common prefix, then common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });

  if (prefix + suffix < n || prefix + suffix < m) {
    // Sentinel slots past the end (-1 old, -2 new) so snake loops need no
    // bounds checks; the sentinels are never equal to each other or to a
    // real id (>= 0).
    const aExt = new Int32Array(n - suffix - prefix + 1);
    aExt.set(aIds.subarray(prefix, n - suffix));
    aExt[n - suffix - prefix] = -1;
    const bExt = new Int32Array(m - suffix - prefix + 1);
    bExt.set(bIds.subarray(prefix, m - suffix));
    bExt[m - suffix - prefix] = -2;
    runs.push(...editRuns(aExt, bExt));
  }

  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;

  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
    } else {
      let c = changes[changes.length - 1];
      if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
        c = { o, p, dels: 0, ins: 0 };
        changes.push(c);
      }
      if (r.kind === DELETE) {
        c.dels += r.count;
        o += r.count;
        deleted += r.count;
      } else {
        c.ins += r.count;
        p += r.count;
        inserted += r.count;
      }
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h && h[h.length - 1];
    if (prev && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) {
      h.push(c);
    } else {
      hunks.push([c]);
    }
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];

  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;

    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);

    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const line = a[at];
        out.push(line.endsWith('\n') ? `${KEEP}${line}` : `${KEEP}${line}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = a[c.o + i];
        out.push(line.endsWith('\n') ? `${DELETE}${line}` : `${DELETE}${line}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = b[c.p + i];
        out.push(line.endsWith('\n') ? `${INSERT}${line}` : `${INSERT}${line}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = a[at];
      out.push(line.endsWith('\n') ? `${KEEP}${line}` : `${KEEP}${line}\n%\n`);
    }
  }

  return out.join('');
}
