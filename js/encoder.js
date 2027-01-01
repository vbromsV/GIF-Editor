// Sätter ihop en GIF av bildrutor: räknar ut vad som ändrats mellan rutorna,
// fördelar kodningen på flera trådar och skriver filen.

const poolSize = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
let workers = [];
const jobs = new Map();
let nextId = 0;

function encodeInWorker(rgba, w, h, options) {
  while (workers.length < poolSize) {
    const worker = new Worker(new URL('./gif-worker.js', import.meta.url), { type: 'module' });
    worker.load = 0;
    worker.onmessage = ({ data }) => {
      worker.load--;
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      data.error ? job.reject(new Error(data.error)) : job.resolve(data);
    };
    worker.onerror = (e) => {
      for (const job of jobs.values()) job.reject(new Error(e.message || 'Kodningen kraschade'));
      jobs.clear();
      workers.forEach((w) => w.terminate());
      workers = [];
    };
    workers.push(worker);
  }
  const worker = workers.reduce((a, b) => (b.load < a.load ? b : a));
  worker.load++;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    jobs.set(id, { resolve, reject });
    worker.postMessage({ id, rgba, w, h, options }, [rgba.buffer]);
  });
}

// Håller reda på vilken källfärg varje pixel senast ritades med. En pixel skickas
// bara på nytt när den avviker mer än `threshold`, så felen kan inte byggas på.
export class Differ {
  constructor(w, h, { threshold, alpha }) {
    Object.assign(this, { w, h, threshold, alpha, shown: null });
  }

  // Returnerar ändrat område, eller null om inget syns ha ändrats.
  next(rgba) {
    const { w, h } = this;
    const px = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h);
    if (this.alpha) return this.nextAlpha(px);
    if (!this.shown) {
      this.shown = px.slice();
      for (let i = 0; i < px.length; i++) px[i] |= 0xff000000;
      return { x: 0, y: 0, w, h, rgba: new Uint8ClampedArray(px.slice().buffer) };
    }
    const { shown, threshold: t } = this;
    const keep = new Uint8Array(px.length);
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const a = px[i], b = shown[i];
        if (a === b) continue;
        const dr = (a & 255) - (b & 255);
        const dg = ((a >> 8) & 255) - ((b >> 8) & 255);
        const db = ((a >> 16) & 255) - ((b >> 16) & 255);
        if (dr <= t && dr >= -t && dg <= t && dg >= -t && db <= t && db >= -t) continue;
        shown[i] = a;
        keep[i] = 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    if (x1 < 0) return null;
    return this.cut(px, x0, y0, x1, y1, (i) => keep[i]);
  }

  // Genomskinlig källa: varje ruta ritas om i sin helhet på tom bakgrund.
  nextAlpha(px) {
    const { w, h } = this;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (px[i] >>> 24 < 128) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    if (x1 < 0) x0 = y0 = x1 = y1 = 0;
    return this.cut(px, x0, y0, x1, y1, (i) => px[i] >>> 24 >= 128);
  }

  cut(px, x0, y0, x1, y1, keep) {
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const out = new Uint32Array(cw * ch);
    for (let y = 0, o = 0; y < ch; y++) {
      for (let x = 0, i = (y + y0) * this.w + x0; x < cw; x++, i++, o++) {
        if (keep(i)) out[o] = px[i] | 0xff000000;
      }
    }
    return { x: x0, y: y0, w: cw, h: ch, rgba: new Uint8ClampedArray(out.buffer) };
  }
}

export const encodeRegion = (region, options) =>
  encodeInWorker(region.rgba, region.w, region.h, options);

export const imageBytes = (img) => 8 + 10 + img.table.length + img.data.length;

// frames: async-iterator av { rgba, delay } där delay är i hundradels sekunder.
export async function encodeGif(frames, w, h, options, { onFrame, signal } = {}) {
  const differ = new Differ(w, h, options);
  const parts = [];
  const pending = new Set();
  let failed = null, done = 0;
  for await (const { rgba, delay } of frames) {
    signal?.throwIfAborted();
    if (failed) throw failed;
    const region = differ.next(rgba);
    done++;
    if (!region) { parts.at(-1).delay += delay; onFrame?.(done); continue; }
    const { x, y, w: rw, h: rh } = region;
    const part = { delay, x, y, w: rw, h: rh, img: null };
    parts.push(part);
    const job = encodeRegion(region, options)
      .then((img) => { part.img = img; }, (e) => { failed = e; })
      .finally(() => pending.delete(job));
    pending.add(job);
    if (pending.size >= poolSize * 2) await Promise.race(pending);
    onFrame?.(done);
  }
  await Promise.all(pending);
  signal?.throwIfAborted();
  if (failed) throw failed;
  return new Blob(assemble(parts, w, h, options.alpha), { type: 'image/gif' });
}

function assemble(parts, w, h, alpha) {
  const u16 = (v) => [v & 255, (v >> 8) & 255];
  const out = [new Uint8Array([
    ...new TextEncoder().encode('GIF89a'), ...u16(w), ...u16(h), 0x70, 0, 0,
    // Upprepa för alltid
    0x21, 0xff, 11, ...new TextEncoder().encode('NETSCAPE2.0'), 3, 1, 0, 0, 0,
  ])];
  for (const p of parts) {
    const { table, bits, data, transparent } = p.img;
    out.push(new Uint8Array([
      0x21, 0xf9, 4, ((alpha ? 2 : 1) << 2) | (transparent ? 1 : 0), ...u16(Math.min(65535, p.delay)), 0, 0,
      0x2c, ...u16(p.x), ...u16(p.y), ...u16(p.w), ...u16(p.h), 0x80 | (bits - 1),
    ]), table, data);
  }
  out.push(new Uint8Array([0x3b]));
  return out;
}
