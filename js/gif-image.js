// Kodar en bildruta (RGBA) till ett GIF-bildblock: palett + LZW-data.
// Pixlar med alpha 0 blir genomskinliga, dvs "behåll det som redan visas".
import { quantize } from '../vendor/gifenc.js';

const BAYER = new Float32Array([
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
].map((v) => (v + 0.5) / 64 - 0.5));

const nearestCache = new Int16Array(1 << 18);
const MAX_SAMPLES = 120000;

export function encodeImage(rgba, w, h, { colors = 256, dither = 0, lossy = 0 }) {
  const px = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h);
  let opaque = 0;
  for (let i = 0; i < px.length; i++) if (px[i] >>> 24) opaque++;
  const transparent = opaque < px.length;
  const max = transparent ? Math.min(colors, 255) : colors;
  const offset = transparent ? 1 : 0; // index 0 är genomskinlig när det behövs

  const indices = new Uint8Array(px.length);
  let palette = exactPalette(px, max, offset, indices);
  if (!palette) {
    palette = quantize(sample(px, opaque), max, { format: 'rgb565' });
    mapPixels(rgba, w, h, palette, offset, dither, indices);
  }

  const size = palette.length + offset;
  const bits = Math.max(1, Math.ceil(Math.log2(size)));
  const table = new Uint8Array(3 << bits);
  palette.forEach((c, i) => table.set([c[0], c[1], c[2]], (i + offset) * 3));

  const data = lzw(indices, Math.max(2, bits), lossy ? similar(palette, offset, lossy) : null);
  return { table, bits, data, transparent };
}

// Få färger (skärminspelning, befintlig GIF): använd dem exakt, utan förlust.
function exactPalette(px, max, offset, indices) {
  const seen = new Map();
  let last = 0, lastIndex = 0;
  for (let i = 0; i < px.length; i++) {
    const c = px[i];
    if (!(c >>> 24)) continue;
    if (c !== last) {
      let n = seen.get(c);
      if (n === undefined) {
        if (seen.size >= max) return null;
        n = seen.size + offset;
        seen.set(c, n);
      }
      last = c; lastIndex = n;
    }
    indices[i] = lastIndex;
  }
  const out = [...seen.keys()].map((c) => [c & 255, (c >> 8) & 255, (c >> 16) & 255]);
  return out.length ? out : [[0, 0, 0]];
}

function sample(px, opaque) {
  // Udda steg så att urvalet inte hamnar i samma kolumner rad efter rad.
  const step = Math.max(1, Math.ceil(opaque / MAX_SAMPLES)) | 1;
  const out = new Uint32Array(Math.ceil(opaque / step));
  let seen = 0, n = 0;
  for (let i = 0; i < px.length; i++) {
    if (px[i] >>> 24 && seen++ % step === 0) out[n++] = px[i];
  }
  return new Uint8Array(out.buffer);
}

function mapPixels(rgba, w, h, palette, offset, dither, indices) {
  nearestCache.fill(-1);
  const n = palette.length;
  const flat = new Int16Array(n * 3);
  palette.forEach((c, i) => flat.set([c[0], c[1], c[2]], i * 3));
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v) | 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const p = i * 4;
      if (!rgba[p + 3]) continue;
      const d = dither * BAYER[((y & 7) << 3) | (x & 7)];
      const r = clamp(rgba[p] + d), g = clamp(rgba[p + 1] + d), b = clamp(rgba[p + 2] + d);
      const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      let best = nearestCache[key];
      if (best < 0) {
        let min = Infinity;
        for (let k = 0, q = 0; k < n; k++, q += 3) {
          const dr = flat[q] - r, dg = flat[q + 1] - g, db = flat[q + 2] - b;
          const e = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (e < min) { min = e; best = k; }
        }
        nearestCache[key] = best;
      }
      indices[i] = best + offset;
    }
  }
}

// För varje färg: närmaste färger som får ersätta den när det ger längre LZW-träffar.
function similar(palette, offset, limit) {
  const lists = new Array(palette.length + offset).fill(null);
  palette.forEach((a, i) => {
    const near = [];
    palette.forEach((b, j) => {
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (i !== j && d <= limit) near.push([d, j + offset]);
    });
    near.sort((x, y) => x[0] - y[0]);
    if (near.length) lists[i + offset] = near.slice(0, 8).map((x) => x[1]);
  });
  return lists;
}

// Trie som uppslagstabell. Generationsräknaren gör att den slipper nollställas.
const trie = new Uint32Array(4096 * 256);
let generation = 0;

function lzw(indices, minSize, alike) {
  let out = new Uint8Array(Math.max(1024, indices.length >> 1));
  let len = 0, acc = 0, nbits = 0, block = 0;
  out[len++] = minSize;
  block = len++;
  const byte = (b) => {
    if (len + 2 >= out.length) { const n = new Uint8Array(out.length * 2); n.set(out); out = n; }
    out[len++] = b;
    if (len - block === 256) { out[block] = 255; block = len++; }
  };
  const clear = 1 << minSize;
  let size = minSize + 1, next = clear + 2;
  const emit = (code) => {
    acc |= code << nbits; nbits += size;
    while (nbits >= 8) { byte(acc & 255); acc >>>= 8; nbits -= 8; }
  };
  const reset = () => {
    if (++generation >= 1 << 20) { trie.fill(0); generation = 1; }
    size = minSize + 1; next = clear + 2;
  };
  const child = (code, k) => {
    const v = trie[(code << 8) | k];
    return v >>> 12 === generation ? v & 4095 : -1;
  };

  emit(clear); reset();
  let cur = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    let c = child(cur, k);
    if (c < 0 && alike && alike[k]) {
      const list = alike[k];
      for (let j = 0; j < list.length && c < 0; j++) c = child(cur, list[j]);
    }
    if (c >= 0) { cur = c; continue; }
    emit(cur);
    if (next < 4096) {
      trie[(cur << 8) | k] = (generation << 12) | next;
      if (next === 1 << size) size++;
      next++;
    } else {
      emit(clear); reset();
    }
    cur = k;
  }
  emit(cur);
  // Avkodaren lägger till en post även här, så kodbredden kan behöva växa.
  if (next < 4096 && next === 1 << size) size++;
  emit(clear + 1);
  if (nbits) byte(acc & 255);
  if (len - block > 1) { out[block] = len - block - 1; out[len++] = 0; } else out[block] = 0;
  return out.slice(0, len);
}
