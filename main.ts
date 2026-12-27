// Last-Line Deduper: keep each distinct line's last occurrence, in order.
//
// One backward byte scan over the raw Buffer (no string decode, so a BOM
// and Unicode separators are ordinary bytes). Every byte feeds a cheap
// rotate-xor hash as it is scanned -- sampled hashes are not enough here,
// because lines that share a long prefix and suffix would collide en
// masse and turn probing quadratic. Lines of 1-2 bytes, the most common
// duplicates, skip the table entirely through direct bitmaps. Longer
// lines go through an open-addressing table split into a one-byte
// fingerprint array (probing reads only that small, cache-friendly
// array), the kept line's start, and its full hash for rehashing on
// grow. A fingerprint hit is verified byte for byte, so engineered
// hash collisions cannot merge distinct lines. Kept lines are compacted
// in place from the end of the buffer (short ones copied by hand,
// backwards, since the move overlaps), so the answer is the tail of the
// input buffer: last-occurrence order, one copy, no extra allocation.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const name = readdirSync(inputDir)[0];
const buf = readFileSync(inputDir + "/" + name);
const n = buf.length;
const out = outputDir + "/" + name.slice(0, -3) + ".out";

// A single line is its own answer.
if (buf.indexOf(10) === n - 1) {
  writeFileSync(out, buf);
} else {
  let cap = 1024;
  while (cap < n / 6) cap <<= 1;
  let mask = cap - 1;
  let limit = cap * 0.85;
  let tabS = new Int32Array(cap); // kept start + 1, 0 = empty via tabF
  let tabF = new Uint8Array(cap); // fingerprint, 0 = empty
  let tabH = new Int32Array(cap); // full hash, for rehashing on grow
  let used = 0;
  let w = n; // write pointer: kept bytes accumulate in buf[w..n]
  let end = n; // current line is buf[start..end], end just past its LF
  let i = n - 2;
  const seen1 = new Uint8Array(256);
  const seen2 = new Uint8Array(65536);

  while (end > 0) {
    // Scan the line's content backward, rotate-xor hashing as we go.
    let h = 0x811c9dc5 | 0;
    while (i >= 0) {
      const b = buf[i];
      if (b === 10) break;
      h = (((h << 5) | (h >>> 27)) ^ b) | 0;
      i--;
    }
    const start = i + 1;
    i--;
    const len = end - start - 1;

    if (len === 2) {
      const k = buf[start] * 256 + buf[start + 1];
      if (!seen2[k]) {
        seen2[k] = 1;
        const b0 = buf[start];
        const b1 = buf[start + 1];
        w -= 3;
        buf[w] = b0;
        buf[w + 1] = b1;
        buf[w + 2] = 10;
      }
      end = start;
      continue;
    }
    if (len === 1) {
      const k = buf[start];
      if (!seen1[k]) {
        seen1[k] = 1;
        w -= 2;
        buf[w] = k;
        buf[w + 1] = 10;
      }
      end = start;
      continue;
    }

    let hash = Math.imul(h ^ (len + 1), 0x9e3779b1);
    hash ^= hash >>> 13;
    const fp = ((hash >>> 24) & 254) | 1;
    let slot = hash & mask;
    for (;;) {
      const f = tabF[slot];
      if (f === 0) {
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
        tabF[slot] = fp;
        tabS[slot] = w + 1;
        tabH[slot] = hash;
        if (++used > limit) {
          // Grow: rehash from stored hashes, no byte rescan.
          const os = tabS;
          const of = tabF;
          const oh = tabH;
          const oc = cap;
          cap <<= 1;
          mask = cap - 1;
          limit = cap * 0.85;
          tabS = new Int32Array(cap);
          tabF = new Uint8Array(cap);
          tabH = new Int32Array(cap);
          for (let j = 0; j < oc; j++) {
            if (of[j] === 0) continue;
            let sl = oh[j] & mask;
            while (tabF[sl] !== 0) sl = (sl + 1) & mask;
            tabF[sl] = of[j];
            tabS[sl] = os[j];
            tabH[sl] = oh[j];
          }
        }
        break;
      }
      if (f === fp) {
        // Verify byte for byte, including that the stored line ends
        // exactly there (its LF at storedStart + len).
        const ss = tabS[slot] - 1;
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
