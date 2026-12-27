const { readFileSync, writeFileSync, readdirSync } = require('node:fs');

// Last-Line Deduper: keep each distinct line's last occurrence, in order.
// One backward byte scan that only counts line length; the packed key is
// built once per line, not per byte. Lines of 1-2 bytes use direct bitmaps;
// lines of 0/3-6 bytes pack exactly into a number key (pack * 8 + len, so
// zero bytes and length survive a table grow; no byte compare needed);
// longer lines use a smaller separate sampled-hash table (first/middle/last
// bytes + length) with a full byte compare on a hash hit, so hash collisions
// can never merge two different lines. Kept lines are compacted in place
// from the end of the buffer, so the answer is a single slice.
function dedupe(buf) {
  const n = buf.length;
  let cap = 1 << 16;
  while (cap < n / 8 && cap < (1 << 21)) cap <<= 1;
  let mask = cap - 1;
  let limit = cap * 0.7;
  let shortTable = new Float64Array(cap);
  let shortCount = 0;
  let capL = 1 << 14;
  while (capL < n / 32 && capL < (1 << 20)) capL <<= 1;
  let maskL = capL - 1;
  let limitL = capL * 0.7;
  let longStarts = new Int32Array(capL).fill(-1);
  let longLens = new Int32Array(capL);
  let longHash = new Int32Array(capL);
  let longCount = 0;
  const seen1 = new Uint8Array(256);
  const seen2 = new Uint8Array(65536);
  let write = n;
  let end = n;
  let len = 0;

  function growShort() {
    const old = shortTable;
    cap <<= 1; mask = cap - 1; limit = cap * 0.7;
    shortTable = new Float64Array(cap);
    for (let i = 0; i < old.length; i++) {
      const v = old[i];
      if (v !== 0) {
        const key = v - 1;
        const l = key % 8;
        const packv = (key - l) / 8;
        let slot = (Math.imul((packv | 0) ^ l, 2654435761) >>> 0) & mask;
        while (shortTable[slot] !== 0) slot = (slot + 1) & mask;
        shortTable[slot] = v;
      }
    }
  }

  function growLong() {
    const os = longStarts, ol = longLens, oh = longHash;
    capL <<= 1; maskL = capL - 1; limitL = capL * 0.7;
    longStarts = new Int32Array(capL).fill(-1);
    longLens = new Int32Array(capL);
    longHash = new Int32Array(capL);
    for (let i = 0; i < os.length; i++) {
      if (os[i] >= 0) {
        let slot = (oh[i] >>> 0) & maskL;
        while (longStarts[slot] >= 0) slot = (slot + 1) & maskL;
        longStarts[slot] = os[i]; longLens[slot] = ol[i]; longHash[slot] = oh[i];
      }
    }
  }

  for (let i = n - 2; i >= -1; i--) {
    const b = i >= 0 ? buf[i] : 10;
    if (b !== 10) {
      len++;
      continue;
    }
    const start = i + 1;
    if (len === 1) {
      const key = buf[start];
      if (!seen1[key]) { seen1[key] = 1; write -= 2; buf[write] = key; buf[write + 1] = 10; }
    } else if (len === 2) {
      const key = buf[start] * 256 + buf[start + 1];
      if (!seen2[key]) { seen2[key] = 1; const b0 = buf[start]; const b1 = buf[start + 1]; write -= 3; buf[write] = b0; buf[write + 1] = b1; buf[write + 2] = 10; }
    } else if (len <= 6) {
      if (shortCount > limit) growShort();
      let pack = 0;
      for (let j = 0; j < len; j++) pack = pack * 256 + buf[start + j];
      const key = pack * 8 + len + 1;
      let slot = (Math.imul((pack | 0) ^ len, 2654435761) >>> 0) & mask;
      for (;;) {
        const v = shortTable[slot];
        if (v === 0) {
          shortTable[slot] = key; shortCount++;
          write -= (len + 1);
          for (let j = len; j >= 0; j--) buf[write + j] = buf[start + j];
          break;
        }
        if (v === key) break;
        slot = (slot + 1) & mask;
      }
    } else {
      if (longCount > limitL) growLong();
      let pack = 0;
      for (let j = start + len - 6; j < start + len; j++) pack = pack * 256 + buf[j];
      const mid = start + (len >> 1);
      // pack's high 16 bits are its first two bytes; reading them back is
      // cheaper than a float division (pack / 2^32) and keeps the exact
      // same hash — dropping the term measurably raised collisions.
      const hv = Math.imul((pack | 0) ^ len, 2654435761)
        ^ Math.imul(buf[start] * 16777216 + buf[start + 1] * 65536 + buf[start + 2] * 256 + buf[start + 3], 2246822519)
        ^ Math.imul(buf[mid - 2] * 16777216 + buf[mid - 1] * 65536 + buf[mid] * 256 + buf[mid + 1], 3266489917)
        ^ Math.imul(buf[start + (len >> 2)] * 65536 + buf[start + ((len * 3) >> 2)] * 256 + buf[start + (len >> 3)], 668265263)
        ^ (buf[start + len - 6] * 256 + buf[start + len - 5]);
      let hv2 = hv ^ (hv >>> 16); hv2 = Math.imul(hv2, 2246822519); hv2 ^= hv2 >>> 13;
      let slot = (hv2 >>> 0) & maskL;
      for (;;) {
        const s2 = longStarts[slot];
        if (s2 < 0) {
          write -= (len + 1);
          buf.copyWithin(write, start, end);
          longStarts[slot] = write; longLens[slot] = len; longHash[slot] = hv2; longCount++;
          break;
        }
        if (longLens[slot] === len && longHash[slot] === hv2) {
          if (len >= 32) { if (buf.compare(buf, s2, s2 + len, start, start + len) === 0) break; }
          else {
            let eq = true;
            for (let j = 0; j < len; j++) if (buf[start + j] !== buf[s2 + j]) { eq = false; break; }
            if (eq) break;
          }
        }
        slot = (slot + 1) & maskL;
      }
    }
    end = start;
    len = 0;
  }
  return buf.subarray(write);
}

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const name of readdirSync(inputDir)) {
  const data = readFileSync(inputDir + '/' + name);
  writeFileSync(outputDir + '/' + name.slice(0, -2) + 'out', dedupe(data));
}
