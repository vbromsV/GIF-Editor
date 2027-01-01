// Beskärningsram. Räknar i bildens pixlar; `scale` är skärmpixlar per bildpixel.
const MIN = 16;

export class Cropper {
  constructor(root, onChange) {
    this.root = root;
    this.onChange = onChange;
    root.innerHTML = `<div class="mask"><div class="box"><div class="grid"></div></div></div>` +
      ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => `<div class="h ${d}" data-dir="${d}"></div>`).join('');
    this.box = root.querySelector('.box');
    this.handles = [...root.querySelectorAll('.h')];
    root.addEventListener('pointerdown', (ev) => this.grab(ev));
  }

  // rect ändras på plats
  set(rect, w, h, aspect) { Object.assign(this, { rect, w, h, aspect }); }

  layout(scale) {
    this.scale = scale;
    const { x, y, w, h } = this.rect;
    Object.assign(this.box.style, { left: x * scale + 'px', top: y * scale + 'px', width: w * scale + 'px', height: h * scale + 'px' });
    for (const el of this.handles) {
      const d = el.dataset.dir;
      el.style.left = (x + (d.includes('w') ? 0 : d.includes('e') ? w : w / 2)) * scale + 'px';
      el.style.top = (y + (d.includes('n') ? 0 : d.includes('s') ? h : h / 2)) * scale + 'px';
    }
  }

  // Största möjliga ram med rätt proportioner kring nuvarande mittpunkt.
  applyAspect(aspect) {
    this.aspect = aspect;
    if (!aspect) return;
    const r = this.rect;
    const w = Math.min(this.w, this.h * aspect), h = w / aspect;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    this.commit(Math.max(0, Math.min(this.w - w, cx - w / 2)), Math.max(0, Math.min(this.h - h, cy - h / 2)), w, h);
  }

  // Exakt storlek från sifferfälten.
  resize(w, h) {
    const r = this.rect;
    if (this.aspect) {
      if (w) h = w / this.aspect; else w = h * this.aspect;
      const k = Math.min(1, this.w / w, this.h / h);
      w *= k; h *= k;
    }
    w = Math.max(MIN, Math.min(this.w, w || r.w));
    h = Math.max(MIN, Math.min(this.h, h || r.h));
    this.commit(Math.min(r.x, this.w - w), Math.min(r.y, this.h - h), w, h);
  }

  commit(x, y, w, h) {
    const r = this.rect;
    r.w = Math.max(1, Math.min(this.w, Math.round(w)));
    r.h = Math.max(1, Math.min(this.h, Math.round(h)));
    r.x = Math.max(0, Math.min(this.w - r.w, Math.round(x)));
    r.y = Math.max(0, Math.min(this.h - r.h, Math.round(y)));
    this.onChange();
  }

  grab(ev) {
    const dir = ev.target.dataset.dir || (ev.target === this.box ? 'move' : null);
    if (!dir || ev.button) return;
    ev.preventDefault();
    const s = { ...this.rect }, sx = ev.clientX, sy = ev.clientY;
    const move = (e) => {
      const dx = (e.clientX - sx) / this.scale, dy = (e.clientY - sy) / this.scale;
      if (dir === 'move') this.commit(s.x + dx, s.y + dy, s.w, s.h);
      else this.drag(dir, s, dx, dy);
    };
    const up = () => {
      this.root.removeEventListener('pointermove', move);
      this.root.removeEventListener('pointerup', up);
      this.root.removeEventListener('pointercancel', up);
    };
    this.root.setPointerCapture(ev.pointerId);
    this.root.addEventListener('pointermove', move);
    this.root.addEventListener('pointerup', up);
    this.root.addEventListener('pointercancel', up);
  }

  drag(dir, s, dx, dy) {
    const W = dir.includes('w'), E = dir.includes('e'), N = dir.includes('n'), S = dir.includes('s');
    const right = s.x + s.w, bottom = s.y + s.h, a = this.aspect;
    const min = Math.min(MIN, this.w, this.h);
    let w = s.w + (E ? dx : W ? -dx : 0);
    let h = s.h + (S ? dy : N ? -dy : 0);
    // Plats från den fasta sidan till bildkanten. På en låst kantdragning växer
    // ramen åt båda håll från mitten av den andra axeln.
    let maxW = W ? right : E ? this.w - s.x : 2 * Math.min(s.x + s.w / 2, this.w - s.x - s.w / 2);
    let maxH = N ? bottom : S ? this.h - s.y : 2 * Math.min(s.y + s.h / 2, this.h - s.y - s.h / 2);
    if (a) {
      if (W || E) w = N || S ? Math.max(w, h * a) : w; else w = h * a;
      maxW = Math.min(maxW, maxH * a);
      w = Math.min(maxW, Math.max(w, min, min * a));
      h = w / a;
    } else {
      w = W || E ? Math.min(maxW, Math.max(min, w)) : s.w;
      h = N || S ? Math.min(maxH, Math.max(min, h)) : s.h;
    }
    const x = W ? right - w : E ? s.x : s.x + (s.w - w) / 2;
    const y = N ? bottom - h : S ? s.y : s.y + (s.h - h) / 2;
    this.commit(x, y, w, h);
  }
}
