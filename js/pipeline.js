// Från redigeringsval till färdiga bildrutor.
import { Differ, encodeGif, encodeRegion, imageBytes } from './encoder.js';

export const QUALITY = {
  small: { colors: 128, dither: 0, threshold: 12, lossy: 15 },
  balanced: { colors: 256, dither: 8, threshold: 7, lossy: 10 },
  high: { colors: 256, dither: 12, threshold: 2, lossy: 0 },
};

// Källans mått efter rotation.
export const orientedSize = (src, e) => (e.rot % 2 ? [src.height, src.width] : [src.width, src.height]);

export function outputSize(src, e) {
  const { w, h } = e.crop;
  const short = Math.min(w, h);
  const k = e.short ? Math.min(1, e.short / short) : 1;
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// Synliga delar av klippet med var sin hastighet: { i, from, to, speed }.
// `cuts` är gränserna i källans tid, `speeds` har ett värde mer än `cuts`.
export function parts(e) {
  const list = e.speeds.map((speed, i) => ({
    i, speed, ramp: 0,
    from: Math.max(e.start, e.cuts[i - 1] ?? -Infinity),
    to: Math.min(e.end, e.cuts[i] ?? Infinity),
  })).filter((p) => p.to - p.from > 1e-6);
  if (e.smooth) {
    // Halva övergångens bredd runt gränsen till nästa del. Ryms alltid i båda delarna.
    list.slice(0, -1).forEach((p, n) => { p.ramp = Math.min(RAMP, (p.to - p.from) / 2, (list[n + 1].to - list[n + 1].from) / 2); });
  }
  return list;
}

const RAMP = 0.4;

// Övergången runt en gräns, om t ligger i någon. u går från 0 till 1.
function rampAt(list, t) {
  const n = list.findIndex((p) => p.ramp && Math.abs(t - p.to) < p.ramp);
  if (n < 0) return null;
  const { to, ramp, speed } = list[n];
  const a = 1 / speed;
  return { from: to - ramp, width: 2 * ramp, u: (t - to + ramp) / (2 * ramp), a, b: 1 / list[n + 1].speed - a };
}

export function speedAt(list, t) {
  const r = rampAt(list, t);
  if (r) return 1 / (r.a + r.b * r.u * r.u * (3 - 2 * r.u));
  return (list.find((p) => t < p.to) || list.at(-1)).speed;
}

// Källtid -> speltid. I övergången följer tidsåtgången en S-kurva (här dess integral).
// Kurvan är symmetrisk, så delarnas längd blir densamma med och utan övergång.
function played(list, t) {
  const r = rampAt(list, t);
  const until = r ? r.from : t;
  const flat = list.reduce((sum, p) => sum + Math.max(0, Math.min(until, p.to) - p.from) / p.speed, 0);
  return r ? flat + r.width * (r.a * r.u + r.b * (r.u ** 3 - r.u ** 4 / 2)) : flat;
}

// Speltid -> källtid, genom intervallhalvering.
function sourceTime(list, out) {
  let lo = list[0].from, hi = list.at(-1).to;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (played(list, mid) <= out) lo = mid; else hi = mid;
  }
  return lo;
}

// Lista med { t, delay }. Delay avrundas löpande så att takten stämmer i snitt,
// och blir aldrig under 2 hundradelar (då bromsar webbläsare GIF:en).
export function makePlan(src, e) {
  let frames = [];
  const list = parts(e);
  if (!e.fps && src.frameList) {
    for (const f of src.frameList) {
      const from = Math.max(f.t, e.start), to = Math.min(f.t + f.dur, e.end);
      if (to - from > 0.001) frames.push({ t: f.t + 0.0005, dur: played(list, to) - played(list, from) });
    }
  } else {
    const fps = e.fps || src.fps;
    const length = played(list, e.end);
    const n = Math.max(1, Math.round(length * fps));
    for (let i = 0; i < n; i++) frames.push({ t: sourceTime(list, i / fps) + 0.0005, dur: length / n });
  }
  if (e.direction === 'reverse') frames.reverse();
  if (e.direction === 'boomerang') frames = frames.concat(frames.slice(1, -1).reverse());

  const plan = [];
  let time = 0, written = 0;
  for (const f of frames) {
    time += f.dur * 100;
    const delay = Math.round(time) - written;
    if (delay < 2 && plan.length) continue;
    plan.push({ t: f.t, delay: Math.max(2, delay) });
    written += Math.max(2, delay);
  }
  return plan;
}

function makeRenderer(src, e, [w, h]) {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: src.kind === 'gif' });
  const [ow, oh] = orientedSize(src, e);
  const rot = [[1, 0, 0, 1, 0, 0], [0, 1, -1, 0, ow, 0], [-1, 0, 0, -1, ow, oh], [0, -1, 1, 0, 0, oh]][e.rot];
  return (draw) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = w !== e.crop.w || h !== e.crop.h;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(w / e.crop.w, h / e.crop.h);
    ctx.translate(-e.crop.x, -e.crop.y);
    if (e.flip) ctx.transform(-1, 0, 0, 1, ow, 0);
    ctx.transform(...rot);
    draw(ctx);
    return ctx.getImageData(0, 0, w, h).data;
  };
}

// Avkodare vill gå framåt. Baklänges delas därför upp i korta bitar som
// avkodas framåt och vänds i minnet.
async function* renderPlan(src, e, plan, size) {
  const render = makeRenderer(src, e, size);
  const chunk = Math.max(4, Math.min(32, Math.floor(64e6 / (size[0] * size[1] * 4))));
  let i = 0;
  while (i < plan.length) {
    let j = i + 1;
    if (j < plan.length && plan[j].t < plan[i].t) {
      while (j < plan.length && j - i < chunk && plan[j].t < plan[j - 1].t) j++;
      const part = plan.slice(i, j);
      const held = [];
      for await (const draw of src.frames(part.map((f) => f.t).reverse())) held.push(render(draw));
      for (const f of part) yield { rgba: held.pop(), delay: f.delay };
    } else {
      while (j < plan.length && plan[j].t >= plan[j - 1].t) j++;
      const part = plan.slice(i, j);
      let k = 0;
      for await (const draw of src.frames(part.map((f) => f.t))) yield { rgba: render(draw), delay: part[k++].delay };
    }
    i = j;
  }
}

const encodeOptions = (src, e) => ({ ...QUALITY[e.quality], alpha: !!src.alpha });

export function exportGif(src, e, { onProgress, signal }) {
  const plan = makePlan(src, e);
  const size = outputSize(src, e);
  return encodeGif(renderPlan(src, e, plan, size), ...size, encodeOptions(src, e), {
    signal,
    onFrame: (n) => onProgress?.(n / plan.length),
  });
}

// Uppskattar filstorleken genom att koda några korta följder av rutor utspridda i klippet.
export async function estimateSize(src, e, signal) {
  const plan = makePlan(src, e);
  const size = outputSize(src, e);
  const options = encodeOptions(src, e);
  const n = plan.length;
  const unique = e.direction === 'boomerang' ? Math.ceil(n / 2) + 1 : n;
  const sorted = plan.slice(0, unique).sort((a, b) => a.t - b.t);
  const pairs = unique <= 8
    ? sorted.slice(1).map((_, i) => i)
    : [0.1, 0.37, 0.63, 0.9].map((f) => Math.max(1, Math.floor(f * (unique - 2))));
  const wanted = [...new Set([0, ...pairs.flatMap((i) => [i - 1, i, i + 1])])].filter((i) => i >= 0).filter((i) => i < unique).sort((a, b) => a - b);
  const render = makeRenderer(src, e, size);
  const images = new Map();
  let k = 0;
  for await (const draw of src.frames(wanted.map((i) => sorted[i].t))) {
    signal?.throwIfAborted();
    images.set(wanted[k++], render(draw));
  }
  signal?.throwIfAborted();
  const cost = async (region) => (region ? imageBytes(await encodeRegion(region, options)) : 0);
  const first = await cost(new Differ(...size, options).next(images.get(0).slice()));
  const deltas = await Promise.all(pairs.map((i) => {
    const differ = new Differ(...size, options);
    // Rutan innan tas med så att små avvikelser under tröskeln hinner byggas upp som i verkligheten.
    if (i) differ.next(images.get(i - 1).slice());
    differ.next(images.get(i).slice());
    return cost(differ.next(images.get(i + 1).slice()));
  }));
  signal?.throwIfAborted();
  const mean = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0;
  return first + mean * (n - 1);
}
