// Make GIF in the real desktop app: open a video, select, crop, preview, create, and everything around it
// (presets, size limit, WebP, overwrite, bad folder, cancel, unplayable sources, projects, persistence).
// FRAMECUT_GIF_CLIPBOARD=1 also checks copy-to-clipboard and paste (it replaces what is on the clipboard).
// FRAMECUT_GIF_SAMPLE=<video> additionally runs the basic flow on a real recording of yours (read only).
const { launchApp } = require('./launch.cjs');
const path = require('node:path'), fs = require('node:fs/promises'), fss = require('node:fs'), os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { run, ffmpeg } = require('../desktop/tools.cjs');
const { inspectGif, inspectWebp } = require('../desktop/gif.cjs');
const shots = path.resolve('test-output', 'gif');
const step = n => console.log('· ' + n);
(async () => {
  await fs.mkdir(shots, { recursive: true });
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'framecut-gifj-')); let app, page; const errors = [];
  const outDir = path.join(temp, 'gifs');
  const start = async () => {
    app = await launchApp({ ...process.env, FRAMECUT_TEST: '1', FRAMECUT_TEST_DIR: path.join(temp, 'data') });
    app.on('console', m => /GONE/.test(m.text()) && errors.push(m.text()));
    await app.evaluate(({ app: a }) => { a.on('render-process-gone', (_e, _wc, d) => console.log('RENDER GONE ' + JSON.stringify(d))); a.on('child-process-gone', (_e, d) => console.log('CHILD GONE ' + JSON.stringify(d))); });
    page = await app.firstWindow(); page.setDefaultTimeout(20000);
    await page.route('**/api/creative/search?*', route => route.fulfill({ json: { items: [], page: 1, pages: 0, total: 0 } }));
    await page.route('**/api/creative/warm?*', route => route.fulfill({ json: { ok: true } }));
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    await page.setViewportSize({ width: 1600, height: 960 });
    await page.locator('.home, .editor, .gifmaker').first().waitFor();
  };
  const gif = fn => page.evaluate(fn);
  // Polls on a timer: the default (animation frames) stalls while the test window is hidden.
  const wait = (fn, arg = null, opts = {}) => page.waitForFunction(fn, arg, { polling: 100, ...opts });
  const state = () => page.evaluate(() => { const g = window.__fc.gif, u = window.__fc.gifUi; return { sel: g.sel.value, crop: g.crop.value, settings: g.settings.value, time: u.time.value, playing: u.playing.value, preview: g.preview.value, exporting: g.exporting.value, source: g.source.value, fresh: g.previewFresh.value, player: u.playerInfo.value, output: g.output.value, fileName: g.fileName.value }; });
  const open = async file => { await page.evaluate(f => window.__fc.gif.openSource({ path: f }), file); await page.locator('.gm-timeline').waitFor(); };
  const previewDone = async () => { await wait(() => window.__fc.gif.preview.value.status === 'done' && window.__fc.gif.previewFresh.value, null, { timeout: 60000 }); return (await state()).preview.result; };
  const created = async () => { await wait(() => ['done', 'error'].includes(window.__fc.gif.exporting.value.status), null, { timeout: 120000 }); const x = (await state()).exporting; assert.equal(x.status, 'done', x.error); return x.result; };
  const setFolder = dir => page.evaluate(d => { const g = window.__fc.gif; g.output.value = { ...g.output.value, folder: d }; }, dir);
  try {
    const clip = path.join(temp, 'Boss fight.mp4'), wmv = path.join(temp, 'Old capture.wmv');
    await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=60', '-f', 'lavfi', '-i', 'sine=frequency=330', '-t', '8', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
    await run(ffmpeg, ['-y', '-v', 'error', '-i', clip, '-t', '5', '-an', '-c:v', 'wmv2', '-b:v', '3M', '-s', '640x360', wmv]);
    await start();

    step('Make GIF is in the main navigation and opens an empty tab that asks for a video');
    await page.locator('.home-nav .nav-item', { hasText: 'Make GIF' }).click();
    await page.locator('.gifmaker .gm-drop').waitFor();
    await setFolder(outDir);
    await page.screenshot({ path: path.join(shots, '01-empty.png') });

    step('open a video: probed in place, timeline thumbnails load');
    await open(clip);
    let s = await state();
    assert.equal(s.source.width, 1280); assert.equal(s.source.fps, 60); assert.deepEqual(s.sel, { from: 0, to: 5 }, 'the first five seconds are selected to begin with');
    await wait(() => { const t = [...document.querySelectorAll('.gm-thumbs img')]; return t.length >= 5 && t.filter(i => i.complete && i.naturalWidth > 0).length >= t.length - 1; }, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => window.__fc.state.media.value.size), 0, 'nothing was added to the media library');

    step('trim: typed times, set start / end at the playhead, dragging a marker, frame steps');
    let startBox = page.locator('.gm-time input[aria-label="Start"]'), endBox = page.locator('.gm-time input[aria-label="End"]');
    await startBox.fill('0:01.5'); await startBox.press('Enter'); await endBox.fill('3.5'); await endBox.press('Enter');
    s = await state(); assert.deepEqual(s.sel, { from: 1.5, to: 3.5 });
    await startBox.fill('nonsense'); await startBox.press('Enter');
    assert.equal(await startBox.getAttribute('aria-invalid'), 'true', 'a time that makes no sense is flagged, not applied'); await startBox.press('Escape');
    assert.deepEqual((await state()).sel, { from: 1.5, to: 3.5 });
    await gif(() => { document.activeElement?.blur(); window.__fc.gifUi.seek(2); }); await page.keyboard.press('i');
    await gif(() => window.__fc.gifUi.seek(4)); await page.keyboard.press('o');
    s = await state(); assert.deepEqual(s.sel, { from: 2, to: 4 }, 'I and O set the ends at the playhead');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft');
    s = await state(); assert.ok(Math.abs(s.time - (4 + 1 / 60)) < 1e-6, 'arrow keys step one frame: ' + s.time);
    await page.keyboard.press('Shift+ArrowLeft'); assert.ok(Math.abs((await state()).time - (3 + 1 / 60)) < 0.02, 'shift + arrow steps a second');
    const edge = await page.locator('.gm-edge.out').boundingBox();
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [edge.x + edge.width / 2, edge.y + edge.height / 2]), 'gm-edge out', 'the end marker is where it is drawn');
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2); await page.mouse.down(); await page.mouse.move(edge.x + edge.width / 2 + 120, edge.y + 20, { steps: 6 }); await page.mouse.up();
    s = await state(); assert.ok(s.sel.to > 4.3 && s.sel.from === 2, 'dragging the end marker moves the end: ' + s.sel.to);
    assert.ok(Math.abs(s.sel.to * 60 - Math.round(s.sel.to * 60)) < 1e-6, 'markers land on whole frames');
    await endBox.fill('4'); await endBox.press('Enter');

    if (process.env.FRAMECUT_GIF_TRACE) { page.on('console', m => m.text().startsWith('FOCUS') && console.log(m.text())); await page.evaluate(() => document.addEventListener('focusin', e => console.log('FOCUS', e.target.outerHTML.slice(0, 70), 'related:', e.relatedTarget?.nodeName, new Error().stack.split('\n').slice(1, 7).join(' | ')), true)); }
    step('timeline zoom');
    const tiles = () => page.locator('.gm-ruler span').allTextContents();
    const wide = await tiles(); await page.keyboard.press('+'); await page.keyboard.press('+'); await page.keyboard.press('+');
    const narrow = await tiles(); assert.notDeepEqual(narrow, wide, 'zooming in changes the ruler'); assert.ok(narrow.some(t => /\.\d/.test(t)), 'zoomed in, the ruler shows fractions of a second: ' + narrow.join(' '));
    await page.keyboard.press('z'); await page.keyboard.press('0'); assert.deepEqual(await tiles(), wide, '0 shows the whole video again');

    step('playback loops over the selection');
    await page.keyboard.press('Home'); await page.keyboard.press(' ');
    await wait(() => window.__fc.gifUi.playing.value && window.__fc.gifUi.time.value > 2.3);
    const seen = []; for (let i = 0; i < 30; i++) { seen.push((await state()).time); await page.waitForTimeout(100); }
    assert.ok(seen.every(t => t >= 2 - 0.05 && t <= 4 + 0.05), 'the playhead stays inside the selection'); assert.ok(seen.some((t, i) => i && t < seen[i - 1] - 0.5), 'and jumps back to the start (loop): ' + seen.map(t => t.toFixed(1)).join(' '));
    const wasPlaying = (await state()).playing, focus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120));
    await page.keyboard.press(' '); assert.equal((await state()).playing, false, `space pauses (was playing: ${wasPlaying}, focus: ${focus})`);

    step('crop: draw, lock a shape, drag a handle, type numbers, reset');
    await page.keyboard.press('c'); await page.locator('.gm-crop-rect').waitFor();
    await page.locator('.gm-panel .fchip', { hasText: /^1:1$/ }).click();
    s = await state(); assert.deepEqual(s.crop, { x: 280, y: 0, w: 720, h: 720 }, 'the largest centered square');
    const h = await page.locator('.gm-h.h11').boundingBox();
    await page.mouse.move(h.x + 6, h.y + 6); await page.mouse.down(); await page.mouse.move(h.x - 100, h.y - 60, { steps: 6 }); await page.mouse.up();
    s = await state(); assert.ok(s.crop.w < 700 && s.crop.w === s.crop.h, `a corner drag keeps the square: ${s.crop.w}×${s.crop.h}`);
    const rect = await page.locator('.gm-crop-rect').boundingBox();
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await page.mouse.down(); await page.mouse.move(rect.x + rect.width / 2 - 80, rect.y + rect.height / 2 + 10, { steps: 5 }); await page.mouse.up();
    const moved = (await state()).crop; assert.ok(moved.x < s.crop.x && moved.w === s.crop.w, 'dragging inside moves the box');
    await page.locator('.gm-panel .fchip', { hasText: /^Free$/ }).click();
    const wBox = page.locator('input[aria-label="Crop W"]'); await wBox.fill('400'); await wBox.press('Enter');
    const xBox = page.locator('input[aria-label="Crop X"]'); await xBox.fill('100'); await xBox.press('Enter');
    s = await state(); assert.equal(s.crop.w, 400); assert.equal(s.crop.x, 100); assert.notEqual(s.crop.w, s.crop.h, 'free shape: width changes alone');
    await page.screenshot({ path: path.join(shots, '02-crop.png') });
    await page.locator('.gm-viewbar button', { hasText: 'Cropped view' }).click();
    const frameBox = await page.locator('.gm-frame').boundingBox(); assert.ok(Math.abs(frameBox.width / frameBox.height - s.crop.w / s.crop.h) < 0.02, 'the cropped view has the crop’s shape');
    await page.locator('.gm-xywh button', { hasText: 'Reset' }).click(); assert.equal((await state()).crop, null);
    await page.locator('.gm-panel .fchip', { hasText: /^16:9$/ }).click(); assert.equal((await state()).crop, null, '16:9 of a 16:9 video is the whole picture');
    await page.locator('.gm-panel .fchip', { hasText: /^9:16$/ }).click(); s = await state(); assert.deepEqual([s.crop.w, s.crop.h], [405, 720]);

    step('presets fill in the settings and stay editable; your own can be saved');
    await page.locator('.gm-preset', { hasText: 'Small file' }).click();
    s = await state(); assert.deepEqual([s.settings.colors, s.settings.fps, s.settings.resolution, s.settings.preset], [128, 15, 320, 'small']);
    await page.locator('.gm-preset', { hasText: 'Gameplay showcase' }).click();
    s = await state(); assert.deepEqual([s.settings.colors, s.settings.fps, s.settings.loop, s.settings.dither], [256, 30, 'infinite', 'bayer']);
    await page.locator('.gm-panel .gm-chips[aria-label="Frame rate"] .fchip', { hasText: /^20$/ }).click();
    s = await state(); assert.equal(s.settings.fps, 20); assert.equal(s.settings.preset, 'custom', 'changing a control makes it Custom');
    await page.locator('.gm-preset.save').click(); await page.locator('.modal input').fill('Discord clips'); await page.locator('.modal .btn.primary').click();
    await page.locator('.gm-preset', { hasText: 'Discord clips' }).waitFor();
    await page.locator('.gm-preset', { hasText: 'High quality' }).click(); await page.locator('.gm-preset', { hasText: 'Discord clips' }).click();
    s = await state(); assert.equal(s.settings.fps, 20); assert.equal(s.settings.dither, 'bayer');

    step('tooltips explain the advanced settings');
    await page.locator('.gm-adv-head').click();
    await page.locator('.gm-adv-body label', { hasText: 'Dithering' }).hover(); await page.locator('.tooltip').waitFor();
    assert.match(await page.locator('.tooltip').innerText(), /Error diffusion.*Bayer/s);
    await page.mouse.move(5, 5);

    step('preview: a real encode shown next to the video, with measured size');
    await page.locator('.gm-actions .btn', { hasText: 'Generate preview' }).click();
    let pv = await previewDone(); s = await state();
    assert.equal(pv.actual, true); assert.equal(pv.frames, 40); assert.deepEqual([pv.width, pv.height], [360, 640], '9:16 crop at 640 long edge');
    await page.locator('.gm-gif-canvas').waitFor(); await wait(() => window.__fc.gifUi.playerInfo.value?.frames === 40);
    assert.match(await page.locator('.gm-summary .gm-size').innerText(), /File size/); assert.match(await page.locator('.gm-preview-note').innerText(), /whole GIF/);
    assert.equal(await page.locator('.gm-views.both .gm-view').count(), 2, 'video and GIF side by side');
    await page.waitForTimeout(600); await page.screenshot({ path: path.join(shots, '03-preview-side-by-side.png') });
    const lit = await page.evaluate(() => { const c = document.querySelector('.gm-gif-canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4000) if (d[i] + d[i + 1] + d[i + 2] > 60) n++; return n; });
    assert.ok(lit > 20, 'the preview canvas shows a picture');
    step('preview follows the settings by itself (debounced) and marks itself out of date meanwhile');
    await page.locator('.gm-adv-body [aria-label="Colors"] button', { hasText: /^32$/ }).click();
    assert.equal((await state()).fresh, false);
    const pv32 = await previewDone(); assert.equal(pv32.colors, 32); assert.ok(pv32.bytes < pv.bytes, `32 colors is smaller: ${pv32.bytes} < ${pv.bytes}`);
    step('loop count as the browser reads it from the file');
    await page.locator('select[aria-label="Looping"]').selectOption('once'); await previewDone();
    await wait(() => window.__fc.gifUi.playerInfo.value?.repetitions === 0); // plays once
    await page.locator('select[aria-label="Looping"]').selectOption('count'); const times = page.locator('input[aria-label="Times to play"]'); await times.fill('3'); await times.press('Enter'); await previewDone();
    await wait(() => window.__fc.gifUi.playerInfo.value?.repetitions === 2); // 3 plays = 2 repeats
    await page.locator('select[aria-label="Looping"]').selectOption('infinite');

    step('create the GIF: progress, then the real file and its facts');
    await page.keyboard.press('Control+Enter');
    let r = await created();
    assert.ok(fss.existsSync(r.output) && r.output.startsWith(outDir), r.output); assert.match(path.basename(r.output), /^Boss fight 00m02s 2s\.gif$/, 'named from the video and the time');
    let info = await inspectGif(r.output); assert.deepEqual([info.width, info.height, info.frames, info.duration, info.loop], [360, 640, 40, 2, 0]); assert.ok(info.globalColors <= 32);
    assert.match(await page.locator('.gm-result').innerText(), new RegExp(r.bytes.toLocaleString() + ' bytes'));
    await page.screenshot({ path: path.join(shots, '04-created.png') });
    step('the automatic name never overwrites; a typed name asks first');
    await page.keyboard.press('Control+Enter'); const r2 = await created(); assert.notEqual(r2.output, r.output); assert.match(path.basename(r2.output), /\(2\)\.gif$/);
    const nameBox = page.locator('#gif-file-name'); await nameBox.fill('Boss fight 00m02s 2s'); await page.locator('.gm-create').click();
    await wait(() => window.__fc.gif.exporting.value.status === 'error'); assert.equal((await state()).exporting.code, 'exists');
    await page.locator('.notice.error .btn', { hasText: 'Replace the existing file' }).click(); await created();
    await nameBox.fill('a<b>c?'); assert.equal(await nameBox.inputValue(), 'abc', 'characters Windows does not allow are left out'); await page.locator('.gm-save small.warnc').waitFor();
    step('a folder that cannot be used is reported before any encoding');
    await setFolder(path.join(clip, 'not-a-folder')); await page.locator('.gm-create').click();
    await wait(() => window.__fc.gif.exporting.value.status === 'error'); assert.equal((await state()).exporting.code, 'folder'); assert.match(await page.locator('.notice.error').innerText(), /can’t save to/);
    await setFolder(outDir); await page.locator('button[aria-label="Name it automatically"]').click();

    step('size limit: met on the real file, and the result says what it cost');
    await gif(() => window.__fc.gif.resetCrop());
    await page.locator('.gm-preset', { hasText: 'High quality' }).click();
    await page.keyboard.press('Control+Enter'); const big = await created();
    await page.locator('.gm-target [role=switch]').click();
    const limit = page.locator('input[aria-label="Size limit in megabytes"]'); await limit.fill(String(+(big.bytes * 0.4 / 1e6).toFixed(3))); await limit.press('Tab');
    await page.keyboard.press('Control+Enter'); const fit = await created();
    assert.ok(fit.target.met && fit.bytes <= big.bytes * 0.4 + 1000, `${fit.bytes} fits under ${Math.round(big.bytes * 0.4)}`); assert.equal(fit.width, big.width, 'size was kept (given up last)'); assert.ok(fit.target.changes.length);
    assert.match(await page.locator('.gm-result').innerText(), /Under your .* MB limit, using/);
    await page.screenshot({ path: path.join(shots, '05-size-limit.png') });
    await page.locator('.gm-target [role=switch]').click();

    step('animated WebP');
    await page.locator('.gm-adv-body [aria-label="Format"] button', { hasText: 'Animated WebP' }).click();
    assert.ok(await page.locator('.gm-adv-body .gm-off').count() >= 2, 'GIF-only controls are shown as not applying');
    await page.keyboard.press('Control+Enter'); const webp = await created();
    assert.match(webp.output, /\.webp$/); const wi = await inspectWebp(webp.output); assert.ok(wi.animated && wi.frames === big.frames); assert.ok(webp.bytes < big.bytes, 'WebP is smaller than the same GIF');
    await page.locator('.gm-adv-body [aria-label="Format"] button', { hasText: /^GIF$/ }).click();

    step('cancel a long encode with Esc: nothing is saved');
    await page.locator('.gm-panel .gm-chips[aria-label="Size"] .fchip', { hasText: 'Original' }).click(); await page.locator('.gm-panel .gm-chips[aria-label="Frame rate"] .fchip', { hasText: /^50$/ }).click();
    await startBox.fill('0'); await startBox.press('Enter'); await endBox.fill('8'); await endBox.press('Enter');
    const before = fss.readdirSync(outDir).length;
    await page.locator('.gm-create').click(); await page.locator('.gm-running').waitFor(); await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shots, '06-running.png') });
    await page.locator('.gm-track').click({ position: { x: 5, y: 5 } }); await page.keyboard.press('Escape');
    await wait(() => window.__fc.gif.exporting.value.status === 'idle'); await page.waitForTimeout(500);
    assert.equal(fss.readdirSync(outDir).length, before, 'no file and no temporary file was left');

    if (process.env.FRAMECUT_GIF_CLIPBOARD) {
      step('copy the GIF to the clipboard; paste a copied video file');
      await page.locator('.gm-preset', { hasText: 'Small file' }).click(); await endBox.fill('1'); await endBox.press('Enter');
      await page.keyboard.press('Control+Enter'); const small = await created();
      await page.locator('.gm-result-actions .btn', { hasText: 'Copy' }).click(); await page.locator('.toast', { hasText: 'Copied' }).waitFor();
      const ps = cmd => execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', cmd], { encoding: 'utf8' }).trim();
      assert.equal(ps('(Get-Clipboard -Format FileDropList).FullName').toLowerCase(), small.output.toLowerCase(), 'the clipboard holds the file itself');
      execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', 'Set-Clipboard -LiteralPath $env:P'], { env: { ...process.env, P: wmv } });
      await page.locator('.gm-track').click({ position: { x: 5, y: 5 } }); await page.keyboard.press('Control+v');
      await wait(() => window.__fc.gif.source.value?.name === 'Old capture.wmv', null, { timeout: 15000 });
    }

    step('a video Chromium cannot play (WMV): stills while scrubbing, a playback copy of just the selection');
    await open(wmv); s = await state(); assert.equal(s.source.playable, false);
    await wait(() => document.querySelector('.gm-picture video')?.readyState >= 2, null, { timeout: 30000 });
    await page.keyboard.press(' '); await wait(() => window.__fc.gifUi.playing.value && window.__fc.gifUi.time.value > 0.4, null, { timeout: 15000 }); await page.keyboard.press(' ');
    await page.locator('.gm-preset', { hasText: 'Balanced' }).click(); await page.keyboard.press('Control+Enter'); const fromWmv = await created(); assert.ok(fromWmv.frames > 0 && fromWmv.width === 480);

    step('settings, presets and the folder are remembered after a restart');
    await page.waitForTimeout(1200); await app.close(); await start();
    startBox = page.locator('.gm-time input[aria-label="Start"]'); endBox = page.locator('.gm-time input[aria-label="End"]');
    await page.locator('.home-nav .nav-item', { hasText: 'Make GIF' }).click(); await page.locator('.gm-drop').waitFor();
    s = await state(); assert.equal(s.settings.preset, 'balanced'); assert.equal(s.settings.fps, 20); assert.equal(s.output.folder, outDir);
    assert.ok(await page.evaluate(() => window.__fc.gif.userGifPresets.value.some(p => p.name === 'Discord clips')), 'the saved preset is still there');

    step('from the editor: the edited project, and the selected clip’s own video');
    await page.locator('button[aria-label="Back"]').click(); await page.getByText('New project').first().click(); await page.locator('.editor').waitFor();
    await page.evaluate(async f => { const { state: st, api, edit } = window.__fc; const res = await api('/api/media/import', { paths: [f] }); st.rememberMedia(res.assets); st.commit('Import', p => { p.mediaIds.push(res.assets[0].id); }); edit.addAssets(res.assets, { at: 0 }); }, clip);
    await page.locator('.clip').first().waitFor();
    await page.evaluate(() => window.__fc.state.commit('Trim', p => { const c = p.clips.find(x => x.kind === 'video'); c.in = 2; c.duration = 3; p.clips = p.clips.filter(x => x === c); }));
    const projectLen = await page.evaluate(() => window.__fc.state.duration.value); assert.equal(projectLen, 3);
    await page.locator('.menubar-item', { hasText: 'File' }).click(); await page.locator('.menu-item', { hasText: 'Make GIF from this project' }).click();
    await page.locator('.gm-timeline').waitFor({ timeout: 120000 });
    s = await state(); assert.equal(s.source.project, true); assert.ok(Math.abs(s.source.duration - 3) < 0.2, 'the rendered project is 3 s: ' + s.source.duration);
    await page.keyboard.press('Control+Enter'); const fromProject = await created(); assert.ok(fromProject.frames >= 55, 'a GIF of the whole project');
    await page.locator('button[aria-label="Back"]').click(); await page.locator('.editor').waitFor(); assert.equal(await page.locator('.clip').count() >= 1, true, 'back in the editor with the project intact');
    await page.locator('.track-row.main .clip').first().click({ position: { x: 20, y: 30 } });
    await page.locator('.menubar-item', { hasText: 'File' }).click(); await page.locator('.menu-item', { hasText: 'Make GIF from the selected clip' }).click();
    await wait(() => window.__fc.gif.source.value?.name === 'Boss fight.mp4'); await page.locator('.gm-timeline').waitFor(); s = await state(); assert.deepEqual(s.sel, { from: 2, to: 5 }, 'the part of the video the clip uses is selected');
    await page.screenshot({ path: path.join(shots, '07-from-clip.png') });

    step('from the start screen’s list of edited projects');
    await page.locator('button[aria-label="Back"]').click(); await page.locator('.editor').waitFor();
    await page.locator('.editor-bar .icon-btn[data-tip="Back to projects"]').click(); await page.locator('.home').waitFor();
    await page.locator('.home-nav .nav-item', { hasText: 'Make GIF' }).click();
    await page.evaluate(() => { const g = window.__fc.gif; g.source.value = null; }); // as on a fresh start: the picker
    await page.locator('.gm-picker .gm-card', { hasText: 'Untitled project' }).first().click();
    await wait(() => window.__fc.gif.source.value?.project === true && window.__fc.gif.loading.value === null, null, { timeout: 120000 });
    s = await state(); assert.ok(Math.abs(s.source.duration - 3) < 0.2, 'the project picked from the list was rendered: ' + s.source.duration);
    assert.ok(await page.locator('.gm-picker .gm-card', { hasText: 'Boss fight' }).count() === 0 && s.source.name === 'Untitled project');
    if (process.env.FRAMECUT_GIF_SAMPLE) {
      step('a real recording: ' + path.basename(process.env.FRAMECUT_GIF_SAMPLE));
      const t0 = Date.now(); await open(process.env.FRAMECUT_GIF_SAMPLE); console.log('    opened in', Date.now() - t0, 'ms'); s = await state();
      console.log('    source', s.source.width + 'x' + s.source.height, s.source.fps, 'fps', s.source.vcodec, Math.round(s.source.duration) + ' s');
      const mid = Math.floor(s.source.duration / 2);
      await startBox.fill(String(mid)); await startBox.press('Enter'); await endBox.fill(String(mid + 4)); await endBox.press('Enter');
      await page.locator('.gm-preset', { hasText: 'Gameplay showcase' }).click();
      const t1 = Date.now(); await page.keyboard.press('Control+Enter'); const real = await created();
      console.log('    4 s →', real.width + 'x' + real.height, real.frames, 'frames', (real.bytes / 1e6).toFixed(2), 'MB in', Date.now() - t1, 'ms');
      assert.equal(real.frames, 120); await page.waitForTimeout(1500); await page.screenshot({ path: path.join(shots, '08-real-recording.png') });
    }
    assert.deepEqual(errors, [], 'no errors in the app');
    console.log('GIF JOURNEY PASSED');
  } catch (e) {
    if (page) await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {});
    console.error('GIF JOURNEY FAILED:', e.message, '\n', errors.join('\n')); process.exitCode = 1;
  } finally { await app?.close().catch(() => {}); await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {}); }
})();
