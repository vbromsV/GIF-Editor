// Filmremsa med två handtag och ett spelhuvud.
const MIN = 0.1;

export class Timeline {
  constructor(root, { onTrim, onScrub, onRelease, onCut }) {
    Object.assign(this, { root, onTrim, onScrub, onRelease, onCut, parts: [] });
    root.innerHTML = `<div class="strip"><canvas></canvas><div class="dim a"></div><div class="dim b"></div></div>
      <div class="parts"></div><div class="frame"></div><div class="head"></div>
      <div class="handle start" role="slider" tabindex="0" aria-label="Start"></div>
      <div class="handle end" role="slider" tabindex="0" aria-label="Slut"></div>`;
    for (const k of ['strip', 'frame', 'head']) this[k] = root.querySelector('.' + k);
    this.partsEl = root.querySelector('.parts');
    this.canvas = root.querySelector('canvas');
    [this.dimA, this.dimB] = root.querySelectorAll('.dim');
    this.handles = { start: root.querySelector('.start'), end: root.querySelector('.end') };

    root.addEventListener('pointerdown', (ev) => this.grab(ev));
    for (const [edge, el] of Object.entries(this.handles)) {
      el.addEventListener('keydown', (ev) => {
        const d = { ArrowLeft: -0.1, ArrowRight: 0.1, PageDown: -1, PageUp: 1 }[ev.key];
        if (d) { ev.preventDefault(); this.set(edge, this[edge] + d); this.onRelease(); }
      });
    }
    new ResizeObserver(() => { if (this.src) { this.layout(); this.thumbsLater(); } }).observe(root);
  }

  load(src, start, end) {
    Object.assign(this, { src, start, end, zoomed: false, time: start });
    this.setView();
  }

  clear() { this.src = null; this.job = null; clearTimeout(this.timer); }

  setView() {
    const { duration } = this.src;
    const pad = this.zoomed ? Math.max(0.25, (this.end - this.start) * 0.25) : Infinity;
    this.v0 = Math.max(0, this.start - pad);
    this.v1 = Math.min(duration, this.end + pad);
    this.canvas.getContext('2d').clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.layout();
    this.thumbsLater();
  }

  zoom(on) { this.zoomed = on; this.setView(); }

  set(edge, t) {
    const d = this.src.duration;
    const min = Math.min(MIN, d);
    if (edge === 'start') this.start = Math.max(0, Math.min(t, this.end - min));
    else this.end = Math.min(d, Math.max(t, this.start + min));
    if (this.zoomed && (this.start < this.v0 || this.end > this.v1)) this.setView();
    this.layout();
    this.onTrim(edge);
  }

  range(start, end) { this.start = start; this.end = end; this.setView(); this.onTrim('start'); this.onRelease(); }

  // Delar med egen hastighet: [{ i, from, to, label, on }]. Tom lista döljer dem.
  setParts(list) {
    this.parts = list;
    this.partsEl.innerHTML = list.map((p) => `<div class="part${p.on ? ' on' : ''}"><span>${p.label}</span></div>`).join('');
    this.layoutParts();
  }

  layoutParts() {
    this.parts.forEach((p, n) => {
      const a = this.x(p.from);
      Object.assign(this.partsEl.children[n].style, { left: a + 'px', width: this.x(p.to) - a + 'px' });
    });
  }

  get width() { return this.root.clientWidth - 40; }
  x(t) { return 20 + ((t - this.v0) / (this.v1 - this.v0)) * this.width; }

  layout() {
    const a = this.x(this.start), b = this.x(this.end);
    this.handles.start.style.left = a + 'px';
    this.handles.end.style.left = b + 'px';
    Object.assign(this.frame.style, { left: a + 'px', width: b - a + 'px' });
    Object.assign(this.dimA.style, { left: 0, width: a - 20 + 'px' });
    Object.assign(this.dimB.style, { left: b - 20 + 'px', right: 0 });
    for (const [edge, el] of Object.entries(this.handles)) {
      el.setAttribute('aria-valuemin', 0);
      el.setAttribute('aria-valuemax', this.src.duration.toFixed(1));
      el.setAttribute('aria-valuenow', this[edge].toFixed(1));
    }
    this.layoutParts();
    this.setTime(this.time);
  }

  setTime(t) {
    this.time = t;
    this.head.style.left = this.x(Math.max(this.start, Math.min(this.end, t))) + 'px';
  }

  grab(ev) {
    if (!this.src || ev.button) return;
    ev.preventDefault();
    const left = this.root.getBoundingClientRect().left;
    const px = ev.clientX - left;
    const edge = this.nearest(px);
    const cut = edge ? null : this.parts.slice(1).find((p) => Math.abs(this.x(p.from) - px) < 12);
    const offset = edge ? px - this.x(this[edge]) : cut ? px - this.x(cut.from) : 0;
    const move = (e) => {
      const t = this.v0 + ((e.clientX - left - offset - 20) / this.width) * (this.v1 - this.v0);
      if (edge) this.set(edge, t);
      else if (cut) this.onCut(cut.i - 1, t);
      else this.onScrub(Math.max(this.start, Math.min(this.end, t)));
    };
    const up = () => {
      this.root.removeEventListener('pointermove', move);
      this.root.removeEventListener('pointerup', up);
      this.root.removeEventListener('pointercancel', up);
      if (edge && this.zoomed) this.setView();
      this.onRelease(edge);
    };
    this.root.setPointerCapture(ev.pointerId);
    this.root.addEventListener('pointermove', move);
    this.root.addEventListener('pointerup', up);
    this.root.addEventListener('pointercancel', up);
    if (edge) this.handles[edge].focus({ preventScroll: true });
    else if (!cut) move(ev);
  }

  // Handtagen ligger utanför urvalet: start till vänster, slut till höger.
  // Ligger de tätt väljs det som är närmast fingret.
  nearest(px) {
    const a = this.x(this.start), b = this.x(this.end);
    const inner = Math.min(12, (b - a) / 3);
    if (px >= a - 32 && px <= a + inner) return 'start';
    if (px <= b + 32 && px >= b - inner) return 'end';
    return null;
  }

  thumbsLater() { clearTimeout(this.timer); this.timer = setTimeout(() => this.thumbs(), 120); }

  async thumbs() {
    const src = this.src;
    if (!src) return;
    const job = (this.job = {});
    const ratio = Math.min(2, devicePixelRatio);
    const h = Math.round(this.strip.clientHeight * ratio), w = Math.round(this.strip.clientWidth * ratio);
    if (!w) return;
    const n = Math.max(1, Math.min(16, Math.round(w / (h * Math.max(0.7, Math.min(1.8, src.width / src.height))))));
    const tw = w / n;
    const fresh = new OffscreenCanvas(w, h);
    const g = fresh.getContext('2d');
    const times = Array.from({ length: n }, (_, i) => this.v0 + ((i + 0.5) / n) * (this.v1 - this.v0));
    const k = Math.max(tw / src.width, h / src.height);
    let i = 0;
    try {
      for await (const draw of src.frames(times)) {
        if (this.job !== job) return;
        g.save();
        g.beginPath(); g.rect(i * tw, 0, tw, h); g.clip();
        g.translate((i + 0.5) * tw - (src.width * k) / 2, (h - src.height * k) / 2);
        g.scale(k, k);
        draw(g);
        g.restore();
        if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
        this.canvas.getContext('2d').drawImage(fresh, 0, 0);
        i++;
      }
    } catch (e) { if (this.job === job) console.warn('Miniatyrer', e); }
  }
}
