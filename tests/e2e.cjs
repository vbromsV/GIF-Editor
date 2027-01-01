// Kör appen i Chromium och kontrollerar de färdiga GIF-filerna med ffmpeg.
//   node tests/e2e.cjs [mapp för skärmbilder]      (kräver playwright och ffmpeg)
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gif-'));
const shots = process.argv[2];
const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { maxBuffer: 1e9 });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/^\/app\/?/, '') || 'index.html');
  fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
});

function probe(file) {
  const s = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file]));
  return { w: s.streams[0].width, h: s.streams[0].height, n: +s.streams[0].nb_read_frames, d: +s.format.duration, size: fs.statSync(file).size };
}
const rgb = (...a) => ff(...a, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', path.join(tmp, 'x')) && fs.readFileSync(path.join(tmp, 'x'));
function psnr(a, b) {
  assert.equal(a.length, b.length);
  let e = 0;
  for (let i = 0; i < a.length; i++) e += (a[i] - b[i]) ** 2;
  return e ? 10 * Math.log10(255 ** 2 / (e / a.length)) : Infinity;
}

(async () => {
  // Tidsberoende och osymmetriskt motiv, så att fel ruta, rotation eller spegling syns.
  const video = path.join(tmp, 'klipp.webm');
  ff('-f', 'lavfi', '-i', 'gradients=s=480x640:c0=navy:c1=orange:x0=0:y0=0:x1=480:y1=640:d=4:r=30:speed=0.00001', '-f', 'lavfi', '-i', 'color=white:s=80x80:d=4:r=30',
    '-filter_complex', "[0][1]overlay=x='100*t':y=60", '-c:v', 'libvpx-vp9', '-b:v', '4M', '-deadline', 'realtime', '-cpu-used', '8', video);
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/app/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  const shot = (n) => shots && page.screenshot({ path: path.join(shots, n + '.png') });
  const chip = (id, value) => page.click(`#${id} [data-value="${value}"]`);
  const tab = (n) => page.click(`[data-tab="${n}"]`);
  const load = async (f) => { await page.setInputFiles('#file', f); await page.waitForSelector('#edit:not([hidden])'); };
  const make = async (name) => {
    await page.click('#export');
    await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
    const out = path.join(tmp, name + '.gif');
    await d.saveAs(out);
    const info = probe(out);
    console.log(name, info);
    return { out, ...info };
  };
  const close = async () => { await page.click('#new'); await page.click('#confirm [value=yes]'); await page.waitForSelector('#home:not([hidden])'); };

  await page.goto(url);
  await shot('home');
  await load(video);
  await page.waitForFunction(() => document.querySelector('#summary').textContent.includes('≈'));
  await page.waitForTimeout(400);
  await shot('trim');
  const estimate = await page.textContent('#summary');

  // 1. Standardval
  let g = await make('standard');
  console.log('  uppskattat:', estimate);
  await shot('result');
  assert.deepEqual([g.w, g.h], [360, 480]);
  assert(Math.abs(g.d - 4) < 0.05);
  let q = psnr(rgb('-ss', '2', '-i', video, '-vf', 'scale=360:480'), rgb('-ss', '2', '-i', g.out));
  console.log('  PSNR', q.toFixed(1)); assert(q > 28);

  // 2. Trimma via handtaget, beskär 1:1, rotera + spegla, 2×, 20 fps, högsta kvalitet
  await page.click('#back');
  const t = await page.locator('#timeline').boundingBox();
  await page.mouse.move(t.x + 10, t.y + 30); await page.mouse.down();
  await page.mouse.move(t.x + 10 + (t.width - 40) / 4, t.y + 30, { steps: 8 }); await page.mouse.up();
  const start = +(await page.getAttribute('.handle.start', 'aria-valuenow'));
  assert(Math.abs(start - 1) < 0.1, 'start ' + start);
  await tab('crop'); await chip('aspects', 1); await page.click('#rotate'); await page.click('#flip');
  await page.waitForTimeout(300); await shot('crop');
  await tab('speed'); await page.fill('#length-in', String((4 - start) / 2).replace('.', ',')); await page.press('#length-in', 'Enter');
  await page.waitForFunction(() => document.querySelector('#speed-in').value === '2');
  await page.click('#speed-step [data-step="1"]'); await page.waitForFunction(() => document.querySelector('#speed-in').value === '2,05');
  await page.click('#speed-step [data-step="-1"]'); await page.waitForTimeout(100); await shot('speed');
  await tab('size'); await chip('shorts', 240); await shot('size');
  await tab('fps'); await chip('fpss', 20); await shot('fps');
  await tab('quality'); await chip('qualities', 'high'); await shot('quality');
  g = await make('allt');
  assert.deepEqual([g.w, g.h], [240, 240]);
  assert(Math.abs(g.d - (4 - start) / 2) < 0.06);
  q = psnr(rgb('-ss', String(start + 1), '-i', video, '-vf', 'crop=480:480:0:80,transpose=1,hflip,scale=240:240'), rgb('-ss', '0.5', '-i', g.out));
  console.log('  PSNR', q.toFixed(1)); assert(q > 28);

  // 3. Baklänges med maxstorlek
  await page.click('#back');
  await tab('speed'); await page.click('#speed-reset'); await chip('directions', 'reverse');
  g = await make('baklanges');
  const last = rgb('-i', g.out);
  q = psnr(rgb('-ss', '3.95', '-i', video, '-vf', 'crop=480:480:0:80,transpose=1,hflip,scale=240:240'), last);
  console.log('  PSNR', q.toFixed(1)); assert(q > 28);
  await close();

  // 3b. Delar med olika hastighet: 0–1 s i 1×, 1–3 s i 0,5×, 3–4 s i 2×
  await load(video);
  await tab('speed');
  const tl = await page.locator('#timeline').boundingBox();
  const at = (s) => page.mouse.click(tl.x + 20 + ((tl.width - 40) * s) / 4, tl.y + 30);
  await page.click('#play');
  await at(1); await page.click('#part-add');
  await at(3); await page.click('#part-add');
  await page.fill('#speed-in', '2'); await page.press('#speed-in', 'Enter');
  await at(2); await page.fill('#length-in', '4'); await page.press('#length-in', 'Enter');
  await page.waitForTimeout(300); await shot('delar');
  assert.deepEqual(await page.locator('#timeline .part').allTextContents(), ['1×', '0,5×', '2×']);
  // Mjuk övergång: samma längd, och farten ändras gradvis i stället för i ett hopp
  const jump = await page.evaluate(async () => {
    const { makePlan } = await import('./js/pipeline.js');
    return [false, true].map((smooth) => {
      const plan = makePlan({}, { start: 0, end: 4, cuts: [1, 3], speeds: [1, 0.5, 2], smooth, fps: 25, direction: 'forward' });
      const steps = plan.slice(1).map((f, i) => f.t - plan[i].t);
      return { n: plan.length, max: Math.max(...steps.slice(1).map((s, i) => Math.max(s / steps[i], steps[i] / s))) };
    });
  });
  console.log('  hopp utan/med övergång', JSON.stringify(jump));
  assert.equal(jump[0].n, jump[1].n); assert(jump[0].max > 1.9 && jump[1].max < 1.5);
  g = await make('delar');
  assert(Math.abs(g.d - 5.5) < 0.1);
  for (const [out, from] of [[0.5, 0.5], [3, 2], [5.25, 3.5]]) {
    q = psnr(rgb('-ss', String(from), '-i', video, '-vf', 'scale=360:480'), rgb('-ss', String(out), '-i', g.out));
    console.log('  PSNR', q.toFixed(1)); assert(q > 24);
  }
  await page.click('#back');
  // Flytta en gräns och ta bort delarna igen
  await page.mouse.move(tl.x + 20 + (tl.width - 40) / 4, tl.y + 30); await page.mouse.down();
  await page.mouse.move(tl.x + 20 + (tl.width - 40) / 8, tl.y + 30, { steps: 4 }); await page.mouse.up();
  await page.waitForTimeout(100);
  assert(Math.abs(parseFloat((await page.inputValue('#length-in')).replace(',', '.')) - 5) < 0.1);
  await page.click('#part-remove'); await page.click('#part-remove'); await page.waitForTimeout(100);
  assert.equal(await page.locator('#timeline .part').count(), 0);
  await make('hopslagen'); await close();

  // 4. GIF in, orörd ut: samma antal rutor, längd och pixlar
  const gif = path.join(tmp, 'in.gif');
  ff('-f', 'lavfi', '-i', 'testsrc=s=200x120:d=3:r=10', gif);
  const src = probe(gif);
  await load(gif);
  await page.waitForTimeout(500); await shot('gif');
  g = await make('gif');
  assert.deepEqual([g.w, g.h, g.n], [src.w, src.h, src.n]);
  assert(Math.abs(g.d - src.d) < 0.02);
  q = psnr(rgb('-ss', '1.5', '-i', gif), rgb('-ss', '1.5', '-i', g.out));
  console.log('  PSNR', q); assert(q > 40);
  await page.click('#back');
  await tab('speed'); await chip('directions', 'boomerang');
  g = await make('bumerang');
  assert.equal(g.n, src.n * 2 - 2);
  await close();

  // 5. Genomskinlig GIF behåller genomskinligheten
  const clear = path.join(tmp, 'clear.gif');
  ff('-f', 'lavfi', '-i', 'color=red:s=100x100:d=1:r=10', '-vf', "format=rgba,geq=r=255:g=0:b=0:a='if(lt(hypot(X-20-5*N,Y-50),15),255,0)',split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse", clear);
  await load(clear);
  g = await make('genomskinlig');
  const raw = ff('-ss', '0.5', '-i', g.out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', path.join(tmp, 'x')) && fs.readFileSync(path.join(tmp, 'x'));
  const alphaAt = (x, y) => raw[(y * 100 + x) * 4 + 3];
  assert.equal(alphaAt(45, 50), 255); assert.equal(alphaAt(20, 50), 0); assert.equal(alphaAt(90, 90), 0);
  await close();

  // 6. Maxstorlek hålls även för brusigt material
  const noise = path.join(tmp, 'noise.webm');
  ff('-f', 'lavfi', '-i', 'testsrc2=s=720x720:d=8:r=30', '-vf', 'noise=alls=40:allf=t', '-c:v', 'libvpx-vp9', '-b:v', '20M', '-deadline', 'realtime', '-cpu-used', '8', noise);
  await load(noise);
  await tab('size'); await chip('shorts', 480); await tab('quality'); await chip('limits', 5);
  const t0 = Date.now();
  g = await make('max5');
  console.log('  ms', Date.now() - t0);
  assert(g.size <= 5e6);

  // 7. Bakåtknappen frågar innan arbetet försvinner; avbryt fungerar
  await page.goBack(); await page.waitForSelector('#edit:not([hidden])');
  await page.goBack(); await page.waitForSelector('#confirm[open]');
  await page.click('#confirm [value=no]'); assert(await page.isVisible('#edit'));
  await tab('quality'); await chip('limits', 0); await chip('qualities', 'high');
  await page.click('#export'); await page.waitForTimeout(300); await page.click('#cancel');
  await page.waitForSelector('#progress', { state: 'hidden' }); assert(await page.isVisible('#edit'));

  // 8. Trasig fil ger ett begripligt fel, offline fungerar
  await page.click('#close'); await page.click('#confirm [value=yes]');
  const bad = path.join(tmp, 'bad.mp4'); fs.writeFileSync(bad, 'nej');
  const before = errors.length;
  await page.setInputFiles('#file', bad); await page.waitForSelector('#home-status.error');
  errors.length = before;
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  server.closeAllConnections(); server.close();
  await page.goto(url);
  await load(gif); await make('offline');
  const offline = errors.filter((e) => !/Failed to load|ERR_/.test(e));
  await ctx.close(); await browser.close();
  assert.deepEqual(offline, []);
  console.log('Allt OK');
  fs.rmSync(tmp, { recursive: true });
})().catch((e) => { console.error(e); process.exit(1); });
