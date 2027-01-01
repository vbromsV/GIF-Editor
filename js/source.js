// Gemensamt gränssnitt för video och GIF:
//   width, height, duration, alpha
//   el            element för förhandsvisning
//   currentTime, paused, play(), pause(), rate
//   frames(times) async-iterator som ger (ctx) => void för varje tidpunkt (stigande ordning)
import { parseGif, GifCompositor } from './gif-decode.js';

export async function openSource(file) {
  const head = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  const isGif = String.fromCharCode(...head) === 'GIF';
  return isGif ? new GifSource(parseGif(await file.arrayBuffer())) : VideoSource.open(file);
}

class GifSource {
  constructor(gif) {
    Object.assign(this, { kind: 'gif', gif, width: gif.width, height: gif.height, duration: gif.duration });
    this.frameList = gif.frames;
    this.fps = Math.max(1, Math.min(50, Math.round(gif.frames.length / gif.duration)));
    this.view = new GifCompositor(gif);
    this.el = document.createElement('canvas');
    this.el.width = gif.width;
    this.el.height = gif.height;
    this.ctx = this.el.getContext('2d');
    this.paused = true;
    this.rate = 1;
    this.time = 0;
    this.show(0);
    const last = gif.frames.at(-1);
    this.alpha = [this.view.px, last && new GifCompositor(gif).goto(gif.frames.length - 1).data]
      .some((d) => new Uint32Array(d.buffer).some((c) => !(c >>> 24)));
  }

  show(t) {
    const i = this.view.indexAt(t);
    if (i !== this.shown) this.ctx.putImageData(this.view.goto(i), 0, 0);
    this.shown = i;
  }

  get currentTime() {
    if (this.paused) return this.time;
    return Math.min(this.duration, this.time + ((performance.now() - this.since) / 1000) * this.rate);
  }

  set currentTime(t) {
    this.time = Math.max(0, Math.min(this.duration, t));
    this.since = performance.now();
    this.show(this.time);
  }

  setRate(rate) { this.time = this.currentTime; this.since = performance.now(); this.rate = rate; }

  play() {
    if (!this.paused) return;
    this.since = performance.now();
    this.paused = false;
    const tick = () => {
      if (this.paused) return;
      this.show(this.currentTime);
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  pause() { this.time = this.currentTime; this.paused = true; cancelAnimationFrame(this.raf); }

  async *frames(times) {
    const comp = new GifCompositor(this.gif);
    const canvas = new OffscreenCanvas(this.width, this.height);
    const ctx = canvas.getContext('2d');
    for (const t of times) {
      ctx.putImageData(comp.goto(comp.indexAt(t)), 0, 0);
      yield (target) => target.drawImage(canvas, 0, 0, this.width, this.height);
      await new Promise((r) => setTimeout(r)); // släpp fram gränssnittet
    }
  }

  close() { this.pause(); }
}

const once = (el, ok, ms = 15000) => new Promise((resolve, reject) => {
  const finish = (fn, v) => {
    clearTimeout(timer);
    el.removeEventListener(ok, yes);
    el.removeEventListener('error', no);
    fn(v);
  };
  const yes = () => finish(resolve);
  const no = () => finish(reject, new Error('Webbläsaren kan inte spela upp den här videon.'));
  const timer = setTimeout(() => finish(reject, new Error('Videon svarar inte.')), ms);
  el.addEventListener(ok, yes);
  el.addEventListener('error', no);
});

function makeVideo(url) {
  const el = document.createElement('video');
  el.muted = true;
  el.playsInline = true;
  el.setAttribute('playsinline', '');
  el.disableRemotePlayback = true;
  el.preload = 'auto';
  el.src = url;
  return el;
}

class VideoSource {
  static async open(file) {
    const s = new VideoSource();
    s.kind = 'video';
    s.url = URL.createObjectURL(file);
    s.el = makeVideo(s.url);
    try {
      await once(s.el, 'loadeddata');
      s.width = s.el.videoWidth;
      s.height = s.el.videoHeight;
      if (!s.width) throw new Error('Filen har inget videospår.');
      await s.openDecoder(file);
      s.duration = s.el.duration;
      if (!Number.isFinite(s.duration)) {
        // Inspelningar från webbläsare saknar ofta längd i filen.
        s.duration = s.input ? await s.input.computeDuration() : await s.probeDuration();
      }
      if (!(s.duration > 0)) throw new Error('Kunde inte läsa videons längd.');
    } catch (e) { s.close(); throw e; }
    return s;
  }

  // WebCodecs ger snabb och rutexakt avkodning. Går det inte används <video> med spolning.
  async openDecoder(file) {
    try {
      if (!('VideoDecoder' in window)) return;
      const mb = await import('../vendor/mediabunny.min.js');
      const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) return;
      this.input = input;
      this.sink = new mb.VideoSampleSink(track);
    } catch (e) { console.warn('WebCodecs kunde inte användas', e); }
  }

  async probeDuration() {
    this.el.currentTime = 1e7;
    await once(this.el, 'seeked');
    const d = this.el.currentTime;
    this.el.currentTime = 0;
    return d;
  }

  get currentTime() { return this.el.currentTime; }
  set currentTime(t) {
    // Medan en spolning pågår sparas bara den senaste önskade tiden.
    this.wanted = t;
    if (this.seeking) return;
    this.seeking = true;
    const run = async () => {
      while (this.wanted != null) {
        const to = this.wanted;
        this.wanted = null;
        this.el.currentTime = to;
        await once(this.el, 'seeked', 3000).catch(() => {});
      }
      this.seeking = false;
    };
    run();
  }
  get paused() { return this.el.paused; }
  play() { this.el.play().catch(() => {}); }
  pause() { this.el.pause(); }
  setRate(r) { this.el.playbackRate = Math.max(0.0625, Math.min(16, r)); }

  async *frames(times) {
    let i = 0;
    if (this.sink) {
      const it = this.sink.samplesAtTimestamps(times);
      try {
        for (; i < times.length; i++) {
          let r;
          try { r = await it.next(); } catch (e) { if (this.closed) return; console.warn('Avkodaren gav upp', e); this.sink = null; break; }
          if (r.done) break;
          if (!r.value) {
            // Videospåret börjar en bit in: ta första rutan via <video>.
            yield* this.seekFrames([times[i]]);
            continue;
          }
          const sample = r.value;
          try {
            yield (ctx) => sample.draw(ctx, 0, 0, this.width, this.height);
          } finally { sample.close(); }
        }
      } finally { it.return?.().catch?.(() => {}); }
    }
    if (i < times.length) yield* this.seekFrames(times.slice(i));
  }

  async *seekFrames(times) {
    const el = makeVideo(this.url);
    try {
      await once(el, 'loadeddata');
      for (const t of times) {
        const to = Math.min(t, this.duration - 0.001);
        if (Math.abs(el.currentTime - to) > 1e-4) {
          el.currentTime = to;
          await once(el, 'seeked');
        }
        yield (ctx) => ctx.drawImage(el, 0, 0, this.width, this.height);
      }
    } finally { el.removeAttribute('src'); el.load(); }
  }

  close() {
    this.closed = true;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.input?.dispose?.();
    URL.revokeObjectURL(this.url);
  }
}
