// GIF-läsare. Rutorna hålls komprimerade i minnet och packas upp vid behov,
// så även stora GIF:ar går att öppna på en telefon.

export function parseGif(buffer) {
  const b = new Uint8Array(buffer);
  const u16 = (p) => b[p] | (b[p + 1] << 8);
  if (String.fromCharCode(b[0], b[1], b[2]) !== 'GIF') throw new Error('Inte en GIF');
  const width = u16(6), height = u16(8);
  let p = 13, global = null;
  if (b[10] & 0x80) { const n = 3 << ((b[10] & 7) + 1); global = b.subarray(p, p + n); p += n; }
  const frames = [];
  let gce = {}, time = 0;
  const skip = () => { while (p < b.length && b[p]) p += b[p] + 1; p++; };
  while (p < b.length) {
    const tag = b[p++];
    if (tag === 0x21) {
      const label = b[p++];
      if (label === 0xf9 && b[p] === 4) {
        const f = b[p + 1];
        gce = { dispose: (f >> 2) & 7, delay: u16(p + 2), transparent: f & 1 ? b[p + 4] : -1 };
      }
      skip();
    } else if (tag === 0x2c) {
      const x = u16(p), y = u16(p + 2), w = u16(p + 4), h = u16(p + 6), f = b[p + 8];
      p += 9;
      let table = global;
      if (f & 0x80) { const n = 3 << ((f & 7) + 1); table = b.subarray(p, p + n); p += n; }
      const minSize = b[p++], start = p;
      skip();
      if (p > b.length + 1 || !w || !h || !table) break; // avhuggen fil: behåll det som gick att läsa
      // Webbläsare visar rutor kortare än 2 hundradelar i 0,1 s. Gör likadant.
      const delay = (gce.delay > 1 ? gce.delay : 10) / 100;
      frames.push({
        x, y, w, h, table, minSize, start, interlaced: !!(f & 0x40), t: time, dur: delay,
        dispose: gce.dispose || 0, transparent: gce.transparent ?? -1,
      });
      time += delay;
      gce = {};
    } else break;
  }
  if (!frames.length || !width || !height) throw new Error('GIF:en innehåller inga bilder');
  return { bytes: b, width, height, frames, duration: time };
}

function unpack(bytes, f) {
  const total = f.w * f.h;
  const out = new Uint8Array(total);
  const prefix = new Uint16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
  const clear = 1 << f.minSize, end = clear + 1;
  for (let i = 0; i < clear && i < 4096; i++) suffix[i] = i;
  let size = f.minSize + 1, next = clear + 2, prev = -1, first = 0;
  let p = f.start, left = 0, acc = 0, bits = 0, o = 0;
  while (o < total) {
    while (bits < size) {
      if (!left) { left = bytes[p++]; if (!left) return [out, o]; }
      if (p >= bytes.length) return [out, o];
      acc |= bytes[p++] << bits; bits += 8; left--;
    }
    const code = acc & ((1 << size) - 1);
    acc >>>= size; bits -= size;
    if (code === clear) { size = f.minSize + 1; next = clear + 2; prev = -1; continue; }
    if (code === end) break;
    if (prev < 0) { if (code > clear) break; out[o++] = first = code; prev = code; continue; }
    if (code > next) break; // trasig data
    let c = code, n = 0;
    if (code === next) { stack[n++] = first; c = prev; }
    while (c >= clear) { stack[n++] = suffix[c]; c = prefix[c]; }
    stack[n++] = first = suffix[c];
    while (n && o < total) out[o++] = stack[--n];
    if (next < 4096) {
      prefix[next] = prev; suffix[next] = first; next++;
      if (next === 1 << size && size < 12) size++;
    }
    prev = code;
  }
  return [out, o];
}

export class GifCompositor {
  constructor(gif) {
    this.gif = gif;
    this.image = new ImageData(gif.width, gif.height);
    this.px = new Uint32Array(this.image.data.buffer);
    this.index = -1;
    this.saved = null;
    this.interval = Math.max(10, Math.ceil(gif.frames.length / 12));
    this.snapshots = new Map();
  }

  indexAt(t) {
    const { frames } = this.gif;
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (frames[mid].t <= t + 1e-6) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  goto(target) {
    if (target < this.index) {
      let k = target - (target % this.interval);
      while (k > 0 && !this.snapshots.has(k)) k -= this.interval;
      const snap = this.snapshots.get(k);
      if (snap) { this.px.set(snap.px); this.saved = snap.saved; this.index = k; }
      else { this.px.fill(0); this.saved = null; this.index = -1; }
    }
    while (this.index < target) this.step();
    return this.image;
  }

  step() {
    const { frames, bytes, width, height } = this.gif;
    const last = frames[this.index];
    if (last?.dispose === 2) {
      for (let y = last.y; y < Math.min(height, last.y + last.h); y++) {
        this.px.fill(0, y * width + Math.min(width, last.x), y * width + Math.min(width, last.x + last.w));
      }
    } else if (last?.dispose === 3 && this.saved) this.px.set(this.saved);
    const f = frames[++this.index];
    this.saved = f.dispose === 3 ? this.px.slice() : null;

    const [data, count] = unpack(bytes, f);
    const colors = new Uint32Array(256);
    for (let i = 0; i * 3 < f.table.length; i++) {
      colors[i] = (0xff000000 | (f.table[i * 3 + 2] << 16) | (f.table[i * 3 + 1] << 8) | f.table[i * 3]) >>> 0;
    }
    const rows = f.interlaced ? interlacedRows(f.h) : null;
    for (let i = 0, r = 0; r < f.h; r++) {
      const y = f.y + (rows ? rows[r] : r);
      for (let x = 0; x < f.w; x++, i++) {
        if (i >= count) break;
        const k = data[i];
        if (k !== f.transparent && y < height && f.x + x < width) this.px[y * width + f.x + x] = colors[k];
      }
    }
    if (this.index && this.index % this.interval === 0 && !this.snapshots.has(this.index)) {
      this.snapshots.set(this.index, { px: this.px.slice(), saved: this.saved });
    }
  }
}

function interlacedRows(h) {
  const rows = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
    for (let y = start; y < h; y += step) rows.push(y);
  }
  return rows;
}
