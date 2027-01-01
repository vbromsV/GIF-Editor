import { openSource } from './source.js';
import { Timeline } from './timeline.js';
import { Cropper } from './cropper.js';
import { estimateSize, exportGif, makePlan, orientedSize, outputSize, parts, speedAt } from './pipeline.js';

const $ = (id) => document.getElementById(id);
const MB = 1e6;
const num = (v, d = 1) => v.toLocaleString('sv-SE', { maximumFractionDigits: d });
const clock = (t) => {
  const tenths = Math.round(t * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')},${tenths % 10}`;
};
const bytes = (n) => (n >= MB ? `${num(n / MB, n < 10 * MB ? 1 : 0)} MB` : `${Math.max(1, Math.round(n / 1000))} kB`);

let src = null;   // öppnad fil
let edit = null;  // alla redigeringsval
let tab = 'trim';
let fileName = 'gif';
let resultUrl = null;
let opening = false;

/* ---------- Vyer och bakåtknapp ---------- */

let screen = 'home';
function show(name, push = true) {
  if (push && name !== screen) history.pushState({ screen: name }, '');
  screen = name;
  for (const id of ['home', 'edit', 'result']) $(id).hidden = id !== name;
  if (name === 'edit') requestAnimationFrame(layout);
  else src?.pause();
}
history.replaceState({ screen: 'home' }, '');
addEventListener('popstate', async ({ state }) => {
  const target = state?.screen || 'home';
  if ($('progress').open) { history.pushState({ screen: 'edit' }, ''); $('cancel').click(); return; }
  if (target === 'home' && src) {
    // Ett svep från skärmkanten ska inte kunna kasta bort arbetet.
    history.pushState({ screen }, '');
    if (await confirmClose()) closeSource();
    return;
  }
  if (target === 'result' && !resultUrl) return history.back();
  show(src || target === 'home' ? target : 'home', false);
});

function confirmClose() {
  const d = $('confirm');
  if (d.open) return Promise.resolve(false);
  d.returnValue = 'no';
  d.showModal();
  return new Promise((r) => d.addEventListener('close', () => r(d.returnValue === 'yes'), { once: true }));
}

function closeSource() {
  estimating?.abort();
  clearTimeout(estimateTimer);
  timeline.clear();
  src?.close();
  src = edit = null;
  $('view').replaceChildren();
  show('home');
}

/* ---------- Öppna ---------- */

async function open(file) {
  if (!file || opening) return;
  opening = true;
  const status = $('home-status');
  status.className = '';
  status.textContent = 'Öppnar…';
  try {
    if (src) closeSource();
    src = await openSource(file);
    fileName = (file.name || 'gif').replace(/\.[^.]+$/, '');
    $('name').textContent = file.name || '';
    const isGif = src.kind === 'gif';
    edit = {
      start: 0, end: isGif || src.duration <= 20 ? src.duration : 10,
      rot: 0, flip: false, crop: { x: 0, y: 0, w: src.width, h: src.height }, aspect: 0,
      cuts: [], speeds: [1], part: 0, smooth: true, direction: 'forward',
      short: isGif ? 0 : 360, fit: 0,
      fps: isGif ? 0 : 12,
      quality: isGif ? 'high' : 'balanced', max: 0,
    };
    setupFps();
    $('view').replaceChildren(src.el);
    status.textContent = '';
    show('edit');
    timeline.load(src, edit.start, edit.end);
    $('zoom').setAttribute('aria-pressed', false);
    setTab('trim');
    playRate = 0;
    src.currentTime = edit.start;
    src.play();
    changed();
  } catch (e) {
    console.error(e);
    src = null;
    status.className = 'error';
    status.textContent = `Det gick inte att öppna filen. ${e.message || ''}`;
  } finally {
    opening = false;
    $('file').value = '';
  }
}

$('file').onchange = (e) => open(e.target.files[0]);
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('drop');
  const file = e.dataTransfer.files[0];
  if (!file || (src && !(await confirmClose()))) return;
  open(file);
});

/* ---------- Förhandsvisning ---------- */

const stage = $('stage');
const cropper = new Cropper($('crop'), () => changed());

function layout() {
  if (!edit || $('edit').hidden) return;
  const cropping = tab === 'crop';
  const [ow, oh] = orientedSize(src, edit);
  const c = cropping ? { x: 0, y: 0, w: ow, h: oh } : edit.crop;
  const pad = cropping ? 18 : 0;
  const W = stage.clientWidth - pad * 2, H = stage.clientHeight - pad * 2;
  const k = Math.min(W / c.w, H / c.h);
  const box = { left: pad + (W - c.w * k) / 2 + 'px', top: pad + (H - c.h * k) / 2 + 'px', width: c.w * k + 'px', height: c.h * k + 'px' };
  Object.assign($('view').style, box);
  Object.assign($('crop').style, box);
  $('crop').hidden = !cropping;
  stage.classList.toggle('cropping', cropping);

  const m = new DOMMatrix().translate(-c.x * k, -c.y * k);
  if (edit.flip) m.translateSelf(ow * k, 0).scaleSelf(-1, 1);
  if (edit.rot) {
    m.translateSelf(edit.rot === 3 ? 0 : ow * k, edit.rot === 1 ? 0 : oh * k);
    m.rotateSelf(edit.rot * 90);
  }
  Object.assign(src.el.style, { width: src.width * k + 'px', height: src.height * k + 'px', transform: m.toString() });
  if (cropping) { cropper.set(edit.crop, ow, oh, edit.aspect); cropper.layout(k); }
}
new ResizeObserver(layout).observe(stage);

const partAt = (t) => { const list = parts(edit); return list.find((p) => t < p.to) || list.at(-1); };
let playRate = 0;
let holding = false; // användaren drar i tidslinjen
let wasPlaying = false;
(function tick() {
  requestAnimationFrame(tick);
  if (!src || screen !== 'edit') return;
  const ended = src.el.ended || src.currentTime >= Math.min(edit.end, src.duration - 0.02);
  if (!holding && !src.seeking && (!src.paused || src.el.ended) && (ended || src.currentTime < edit.start - 0.15)) {
    src.currentTime = edit.start;
    if (src.paused) src.play();
  }
  if (!holding && !src.seeking && !src.paused) timeline.setTime(src.currentTime);
  // I en övergång ändras farten i små steg, annars hackar uppspelningen.
  const list = parts(edit), exact = speedAt(list, src.currentTime);
  const speed = list.some((p) => p.speed === exact) ? exact : 2 ** (Math.round(Math.log2(exact) * 6) / 6);
  if (speed !== playRate) src.setRate((playRate = speed));
  const icon = src.paused && !holding ? '#i-play' : '#i-pause';
  const use = $('play').querySelector('use');
  if (use.getAttribute('href') !== icon) {
    use.setAttribute('href', icon);
    $('play').setAttribute('aria-label', icon === '#i-play' ? 'Spela' : 'Pausa');
  }
})();

function togglePlay() { src.paused ? src.play() : src.pause(); }
$('play').onclick = togglePlay;
$('view').onclick = togglePlay;

function hold(t) {
  if (!holding) { holding = true; wasPlaying = !src.paused; src.pause(); }
  src.currentTime = t;
  timeline.setTime(t);
}
function release(edge) {
  if (!holding) return;
  holding = false;
  if (edge === 'end') src.currentTime = Math.max(edit.start, edit.end - 1); // visa hur klippet slutar
  if (wasPlaying) src.play();
}

const timeline = new Timeline($('timeline'), {
  onTrim(edge) {
    edit.start = timeline.start;
    edit.end = timeline.end;
    hold(edge === 'start' ? edit.start : Math.max(edit.start, edit.end - 0.04));
    changed();
  },
  onScrub(t) {
    hold(t);
    const { i } = partAt(t);
    if (i !== edit.part) { edit.part = i; refresh(); }
  },
  onCut(i, t) {
    const list = parts(edit);
    const at = list.findIndex((p) => p.i === i + 1);
    edit.cuts[i] = Math.max(list[at - 1].from + MIN_PART, Math.min(list[at].to - MIN_PART, t));
    hold(edit.cuts[i]);
    changed();
  },
  onRelease: release,
});

/* ---------- Kontroller ---------- */

function setTab(name) {
  tab = name;
  for (const b of $('tabs').children) b.setAttribute('aria-selected', b.dataset.tab === name);
  for (const p of $('panels').children) p.hidden = p.dataset.panel !== name;
  layout();
  if (edit) showParts();
}
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); };

function chips(id, items, key, pick) {
  for (const [value, label, html] of items) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.value = value;
    b.innerHTML = (html || '') + label;
    b.onclick = () => { pick ? pick(value) : (edit[key] = value); changed(); };
    $(id).append(b);
  }
}
const mark = (id, value) => {
  for (const b of $(id).querySelectorAll('.chip')) b.setAttribute('aria-pressed', Math.abs(+b.dataset.value - value) < 0.001 || b.dataset.value === value);
};

// − och + med upprepning när man håller inne. onStep får antal steg, med tecken.
function stepper(el, onStep, onStop) {
  for (const b of el.querySelectorAll('button')) {
    const step = (n) => onStep(b.dataset.step * n);
    let timer;
    const stop = () => { clearTimeout(timer); onStop?.(); };
    b.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      b.setPointerCapture(e.pointerId);
      step(1);
      let n = 0; // håll inne för att rulla, snabbare efter en stund
      const again = () => { step(++n > 20 ? 5 : 1); timer = setTimeout(again, 70); };
      timer = setTimeout(again, 400);
    });
    b.addEventListener('pointerup', stop);
    b.addEventListener('pointercancel', stop);
    b.addEventListener('click', (e) => { if (!e.detail) { step(1); stop(); } }); // tangentbord
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}

// Trimma
for (const el of document.querySelectorAll('.stepper[data-edge]')) {
  const { edge } = el.dataset;
  stepper(el, (n) => timeline.set(edge, timeline[edge] + n * 0.1), () => release(edge));
}
$('zoom').onclick = () => {
  timeline.zoom(!timeline.zoomed);
  $('zoom').setAttribute('aria-pressed', timeline.zoomed);
};
$('trim-reset').onclick = () => {
  timeline.zoomed = false;
  $('zoom').setAttribute('aria-pressed', false);
  timeline.range(0, src.duration);
};

// Beskär
const ratioIcon = (w, h) => { const k = 15 / Math.max(w, h); return `<i style="width:${w * k}px;height:${h * k}px"></i>`; };
chips('aspects', [
  [0, 'Fri'], [-1, 'Original'],
  ...[[1, 1], [9, 16], [16, 9], [4, 5], [3, 4], [4, 3]].map(([w, h]) => [w / h, `${w}:${h}`, ratioIcon(w, h)]),
], 'aspect', (v) => {
  const [ow, oh] = orientedSize(src, edit);
  cropper.set(edit.crop, ow, oh, 0);
  if (v === -1) { edit.aspect = 0; Object.assign(edit.crop, { x: 0, y: 0, w: ow, h: oh }); return; }
  edit.aspect = v;
  cropper.applyAspect(v);
});
$('crop-w').onchange = (e) => { const v = parseInt(e.target.value); v > 0 ? cropper.resize(v, 0) : changed(); };
$('crop-h').onchange = (e) => { const v = parseInt(e.target.value); v > 0 ? cropper.resize(0, v) : changed(); };
for (const id of ['crop-w', 'crop-h']) $(id).onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
$('rotate').onclick = () => {
  const [, oh] = orientedSize(src, edit);
  const { x, y, w, h } = edit.crop;
  Object.assign(edit.crop, { x: oh - y - h, y: x, w: h, h: w });
  edit.rot = (edit.rot + (edit.flip ? 3 : 1)) % 4;
  if (edit.aspect) edit.aspect = 1 / edit.aspect;
  changed();
};
$('flip').onclick = () => {
  edit.crop.x = orientedSize(src, edit)[0] - edit.crop.x - edit.crop.w;
  edit.flip = !edit.flip;
  changed();
};

// Hastighet
chips('directions', [['forward', 'Framåt'], ['reverse', 'Baklänges'], ['boomerang', 'Bumerang']], 'direction');
$('speed').oninput = (e) => {
  const v = 2 ** e.target.value;
  setSpeed(Math.abs(v - 1) < 0.04 ? 1 : v < 2 ? Math.round(v * 20) / 20 : Math.round(v * 10) / 10);
};
// Reglagen gäller den valda delen. Utan delar är det hela klippet.
const MIN_PART = 0.1;
const speed = () => edit.speeds[edit.part];
const split = () => parts(edit).length > 1;
const partLength = () => { const p = parts(edit).find((x) => x.i === edit.part); return p.to - p.from; };
function setSpeed(v) { edit.speeds[edit.part] = Math.max(0.1, Math.min(10, v)); changed(); }

function showParts() {
  const on = tab === 'speed';
  const list = parts(edit);
  if (!list.some((p) => p.i === edit.part)) edit.part = list[0].i;
  $('part-tools').hidden = !on;
  $('part-remove').hidden = $('smooth').hidden = list.length < 2;
  $('smooth').setAttribute('aria-pressed', edit.smooth);
  $('part-add').disabled = partLength() < MIN_PART * 2;
  timeline.setParts(on && list.length > 1 ? list.map((p) => ({ ...p, on: p.i === edit.part, label: num(p.speed, 2) + '×' })) : []);
}
$('part-add').onclick = () => {
  let p = partAt(timeline.time);
  let t = timeline.time;
  if (t - p.from < MIN_PART || p.to - t < MIN_PART) {
    // Spelhuvudet står vid en kant: dela den valda delen på mitten i stället.
    p = parts(edit).find((x) => x.i === edit.part);
    t = (p.from + p.to) / 2;
  }
  edit.cuts.splice(p.i, 0, t);
  edit.speeds.splice(p.i, 0, p.speed);
  edit.part = p.i + 1;
  changed();
};
$('part-remove').onclick = () => {
  // Grannen till vänster tar över; för den första delen den till höger.
  const list = parts(edit);
  const i = edit.part, first = list[0].i === i;
  edit.speeds.splice(i, 1);
  edit.cuts.splice(first ? i : i - 1, 1);
  edit.part = first ? i : i - 1;
  changed();
};

// Speltid för den valda delen, eller för hela GIF:en när den inte är uppdelad. Bumerang spelar klippet två gånger, utan att upprepa ändrutorna.
const turn = () => (edit.direction === 'boomerang' && !split() ? 2 / (edit.fps || src.fps) : 0);
const passes = () => (edit.direction === 'boomerang' && !split() ? 2 : 1);
const gifLength = () => (partLength() / speed()) * passes() - turn();
const setLength = (sec) => setSpeed((partLength() * passes()) / (Math.max(0.05, sec) + turn()));

stepper($('speed-step'), (n) => setSpeed((Math.round(speed() * 20) + n) / 20));
stepper($('length-step'), (n) => setLength((Math.round(gifLength() * 10) + n) / 10));
$('smooth').onclick = () => { edit.smooth = !edit.smooth; changed(); };
$('speed-reset').onclick = () => setSpeed(1);
for (const [id, apply] of [['speed-in', setSpeed], ['length-in', setLength]]) {
  const el = $(id);
  el.onfocus = () => el.select();
  el.onchange = () => { const v = parseFloat(el.value.replace(',', '.')); v > 0 ? apply(v) : changed(); };
  el.onkeydown = (e) => { if (e.key === 'Enter') el.blur(); };
}

// Storlek
chips('shorts', [[240, '240'], [360, '360'], [480, '480'], [720, '720'], [0, 'Original']], 'short');
$('short').oninput = (e) => { edit.short = +e.target.value; changed(); };

// FPS
chips('fpss', [[0, 'Original'], ...[10, 12, 15, 20, 25, 30].map((v) => [v, String(v)])], 'fps');
function setupFps() {
  const gif = src.kind === 'gif';
  $('fpss').firstElementChild.hidden = !gif;
  $('fpss').querySelector('[data-value="12"]').hidden = gif;
}
$('fps').oninput = (e) => { edit.fps = +e.target.value; changed(); };

// Kvalitet
chips('qualities', [['small', 'Liten fil'], ['balanced', 'Balans'], ['high', 'Bäst']], 'quality');
chips('limits', [[0, 'Ingen'], [5, '5 MB'], [10, '10 MB'], [25, '25 MB']], 'max');

/* ---------- Synka gränssnittet ---------- */

// Valen som används vid kodning, med upplösningen sänkt om en maxstorlek kräver det.
const effective = () => ({ ...edit, crop: { ...edit.crop }, cuts: [...edit.cuts], speeds: [...edit.speeds], short: edit.fit || edit.short });

let pending = false;
function changed() {
  edit.fit = 0;
  estimateLater();
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; if (edit) refresh(); });
}

// Rör inte ett fält som användaren skriver i.
const fill = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };

function refresh() {
  layout();
  showParts();
  for (const el of document.querySelectorAll('.stepper[data-edge]')) el.querySelector('output').textContent = clock(edit[el.dataset.edge]);

  const { crop } = edit;
  const [ow, oh] = orientedSize(src, edit);
  fill('crop-w', crop.w);
  fill('crop-h', crop.h);
  const full = crop.w === ow && crop.h === oh;
  mark('aspects', edit.aspect || (full ? -1 : 0));

  $('speed').value = Math.log2(speed());
  fill('speed-in', num(speed(), 2));
  fill('length-in', num(Math.max(0, gifLength()), 2));
  $('speed-reset').setAttribute('aria-pressed', speed() === 1);
  $('speed-label').textContent = split() ? 'Delens fart, ×' : 'Hastighet, ×';
  $('length-label').textContent = split() ? 'Delens tid, sek' : 'Längd, sek';
  mark('directions', edit.direction);

  const short = Math.min(crop.w, crop.h);
  const slider = $('short');
  slider.min = Math.min(80, short);
  slider.max = Math.min(1080, short);
  slider.value = edit.short || short;
  for (const b of $('shorts').children) b.disabled = +b.dataset.value > short;
  mark('shorts', edit.short >= short ? 0 : edit.short);

  $('fps').value = edit.fps || src.fps;
  $('fps-out').textContent = edit.fps ? `${edit.fps} fps` : `≈${src.fps} fps`;
  mark('fpss', edit.fps);
  mark('qualities', edit.quality);
  mark('limits', edit.max);
  summary();
}

let estimate = null;
function summary() {
  const [w, h] = outputSize(src, effective());
  $('short-out').textContent = `${w} × ${h}`;
  $('size-hint').textContent = edit.fit
    ? `Sänkt för att hålla filen under ${edit.max} MB.`
    : 'Siffran är bildens kortaste sida. Halva storleken ger ungefär en fjärdedel så stor fil.';
  const plan = makePlan(src, edit);
  const seconds = plan.reduce((a, f) => a + f.delay, 0) / 100;
  const big = estimate > 25 * MB || (edit.max && estimate > edit.max * MB);
  $('summary').className = big ? 'warn' : '';
  $('summary').innerHTML = `<b>${estimate ? '≈ ' + bytes(estimate) : 'Beräknar…'}</b> · ${w} × ${h} · ${num(seconds)} s · ${plan.length} bilder`;
}

/* ---------- Storleksuppskattning ---------- */

let estimateTimer, estimating = null;
function estimateLater() {
  estimating?.abort();
  clearTimeout(estimateTimer);
  estimateTimer = setTimeout(() => runEstimate().catch((e) => { if (e.name !== 'AbortError') console.warn('Uppskattning', e); }), 350);
}

async function runEstimate() {
  const control = (estimating = new AbortController());
  const { signal } = control;
  const own = src;
  estimate = null;
  let size = await estimateSize(own, effective(), signal);
  const limit = edit.max * MB;
  for (let i = 0; limit && size > limit && i < 6; i++) {
    const short = Math.min(...outputSize(own, effective()));
    const smaller = shrink(short, limit, size);
    if (smaller === short) break;
    edit.fit = smaller;
    size = await estimateSize(own, effective(), signal);
  }
  signal.throwIfAborted();
  estimate = size;
  if (!$('edit').hidden) summary();
}

const shrink = (short, limit, size) =>
  Math.min(short, Math.max(64, Math.floor(short * Math.min(0.97, Math.sqrt((limit * 0.94) / size)))));

/* ---------- Skapa ---------- */

$('export').onclick = async () => {
  if ($('progress').open) return;
  src.pause();
  clearTimeout(estimateTimer);
  const control = new AbortController();
  $('cancel').onclick = () => { control.abort(); estimating?.abort(); };
  $('bar').value = 0;
  $('progress-title').textContent = 'Skapar GIF';
  $('progress').showModal();
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    estimating?.abort();
    if (edit.max && !edit.fit) await runEstimate();
    control.signal.throwIfAborted();
    const limit = edit.max * MB;
    let blob;
    for (let i = 0; i < 4; i++) {
      blob = await exportGif(src, effective(), {
        signal: control.signal,
        onProgress: (p) => { $('bar').value = p; },
      });
      if (!limit || blob.size <= limit) break;
      // Uppskattningen var för snäll: krymp utifrån den verkliga storleken.
      const short = Math.min(...outputSize(src, effective()));
      const smaller = shrink(short, limit, blob.size);
      if (smaller === short || i === 3) break;
      edit.fit = smaller;
      $('progress-title').textContent = `Krymper till under ${edit.max} MB`;
    }
    finish(blob);
  } catch (e) {
    if (e.name !== 'AbortError') {
      console.error(e);
      $('summary').className = 'warn';
      $('summary').innerHTML = '<b>GIF:en kunde inte skapas.</b> Prova ett kortare klipp eller lägre upplösning.';
    } else estimateLater();
  } finally {
    $('progress').close();
    lock?.release().catch(() => {});
  }
};
$('progress').addEventListener('cancel', (e) => { e.preventDefault(); $('cancel').click(); });

function finish(blob) {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  const [w, h] = outputSize(src, effective());
  resultUrl = URL.createObjectURL(blob);
  estimate = blob.size;
  $('result-img').src = resultUrl;
  $('save').href = resultUrl;
  $('save').download = `${fileName}.gif`;
  const over = edit.max && blob.size > edit.max * MB;
  $('result-info').innerHTML = `<b>${bytes(blob.size)}</b> · ${w} × ${h}` +
    (over ? `<br>Gick inte att få under ${edit.max} MB. Korta klippet eller sänk fps.` : '');
  show('result');
}

$('back').onclick = () => { history.back(); };
$('new').onclick = async () => { if (await confirmClose()) closeSource(); };
$('close').onclick = async () => { if (await confirmClose()) closeSource(); };

/* ---------- PWA ---------- */

let installer;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installer = e; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; });
$('install').onclick = async () => { await installer.prompt(); installer = null; $('install').hidden = true; };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));

if (new URLSearchParams(location.search).has('delad')) {
  history.replaceState({ screen: 'home' }, '', './');
  const cache = await caches.open('shared-file');
  const res = await cache.match('shared-file');
  if (res) {
    const file = new File([await res.blob()], decodeURIComponent(res.headers.get('x-name')), { type: res.headers.get('content-type') });
    await cache.delete('shared-file');
    open(file);
  }
}
