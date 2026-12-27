// Last-Line Deduper: keep each distinct line's last occurrence, in order.
//
// Backward byte scan over the raw Buffer (no string decode, so a BOM and
// Unicode separators are ordinary bytes), hashing each line as it is
// scanned. An open-addressing table remembers lines already seen from
// the end -- exactly those whose last occurrence has been kept -- and
// every hash hit is verified byte for byte, so the engineered 32-bit
// hash collisions in the tests cannot merge distinct lines. Kept lines
// are compacted in place from the end of the buffer (short ones copied
// by hand, backwards, since the move overlaps), so the output is the
// tail of the input buffer: last-occurrence order, one copy, no extra
// allocation. The table is sized from the file size and grown by
// rehashing from the stored hashes if the distinct count demands it.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const name = readdirSync("/input")[0];
const buf = readFileSync("/input/" + name);
const n = buf.length;
const out = "/output/" + name.slice(0, -3) + ".out";

// A single line is its own answer.
if (buf.indexOf(10) === n - 1) {
  writeFileSync(out, buf);
} else {
  // Table of [hash, keptStart + 1] pairs; keptStart + 1 == 0 is empty.
  let cap = 1024;
  while (cap < n / 8) cap <<= 1;
  let mask = cap - 1;
  let limit = cap * 0.85;
  let tab = new Int32Array(cap * 2);
  let used = 0;
  let w = n; // write pointer: kept bytes accumulate in buf[w..n]
  let end = n; // current line is buf[start..end], end just past its LF

  while (end > 0) {
    // Scan the line's content backward, FNV-1a hashing as we go.
    let h = 0x811c9dc5 | 0;
    let i = end - 2;
    for (;;) {
      if (i < 0) break;
      const b = buf[i];
      if (b === 10) break;
      h = Math.imul(h ^ b, 0x01000193);
      i--;
    }
    const start = i + 1;
    const len = end - start - 1;
    // One multiply mixes in the length and spreads the low bits.
    const hash = Math.imul(h ^ (len + 1), 0x9e3779b1);

    let slot = hash & mask;
    for (;;) {
      const idx = slot << 1;
      const stored = tab[idx + 1];
      if (stored === 0) {
        // Keep this line: move it down to the write pointer and store
        // the compacted position (later copies land below it, never
        // on it), so byte verification reads the kept copy.
        w -= end - start;
        if (w !== start) {
          if (len < 64) {
            for (let k = len; k >= 0; k--) buf[w + k] = buf[start + k];
          } else {
            buf.copy(buf, w, start, end);
          }
        }
        tab[idx] = hash;
        tab[idx + 1] = w + 1;
        if (++used > limit) {
          // Grow: rehash from stored hashes, no byte rescan.
          const old = tab;
          cap <<= 1;
          mask = cap - 1;
          limit = cap * 0.85;
          tab = new Int32Array(cap * 2);
          for (let j = 0; j < old.length; j += 2) {
            const s = old[j + 1];
            if (s === 0) continue;
            let sl = old[j] & mask;
            while (tab[(sl << 1) + 1] !== 0) sl = (sl + 1) & mask;
            tab[sl << 1] = old[j];
            tab[(sl << 1) + 1] = s;
          }
        }
        break;
      }
      if (tab[idx] === hash) {
        // Verify byte for byte, including that the stored line ends
        // exactly there (its LF at storedStart + len).
        const ss = stored - 1;
        if (buf[ss + len] === 10) {
          let k = 0;
          while (k < len && buf[ss + k] === buf[start + k]) k++;
          if (k === len) break; // duplicate: drop this earlier copy
        }
      }
      slot = (slot + 1) & mask;
    }
    end = start;
  }

  writeFileSync(out, buf.subarray(w));
}
