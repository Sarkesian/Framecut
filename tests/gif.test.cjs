// Make GIF: the settings model, and the service checked against files it really encodes — dimensions,
// frame counts, per-frame delays, the loop block and the palette are all read back from the output.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fss = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startServer } = require('../desktop/server.cjs');
const { run, ffmpeg } = require('../desktop/tools.cjs');
const { inspectGif, inspectWebp } = require('../desktop/gif.cjs');
const G = require('../shared/gif.mjs');

const json = async r => { const d = await r.json(); if (!r.ok) throw Object.assign(Error(d.error), { code: d.code }); return d; };
let dir, s, clip, quad, noisy, src, out;
const api = (url, body, method = body ? 'POST' : 'GET') => fetch(s.url + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }).then(json);
async function waitJob(id, ms = 120000) { const t = Date.now(); for (;;) { const j = await api('/api/jobs/' + id); if (!['queued', 'running'].includes(j.status)) return j; if (Date.now() - t > ms) throw Error('timeout'); await new Promise(r => setTimeout(r, 100)); } }
let n = 0;
// Export through the HTTP API and return the job's result (throws the job's error).
async function make(settings = {}, extra = {}) {
  const format = settings.format || 'gif', output = extra.output || path.join(out, `t${++n}.${format}`);
  const { job } = await api('/api/gif/export', { sourceId: (extra.source || src).id, from: 1, to: 2, crop: null, ...extra, source: undefined, settings: { ...G.GIF_DEFAULTS, optimize: 'balanced', ...settings }, output });
  const j = await waitJob(job); if (j.status !== 'done') throw Object.assign(Error(j.error || j.status), { status: j.status });
  return j.result;
}
// One decoded frame of an output as small RGB, for comparing pictures.
async function frame(file, index, size = '64x36') {
  const r = await run(ffmpeg, ['-v', 'error', '-i', file, '-vf', `select='eq(n\\,${index})',scale=${size.replace('x', ':')}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
  return r.out;
}
const diff = (a, b) => { let t = 0; for (let i = 0; i < a.length; i++) t += Math.abs(a[i] - b[i]); return t / a.length; };
const mean = b => { const m = [0, 0, 0]; for (let i = 0; i < b.length; i += 3) { m[0] += b[i]; m[1] += b[i + 1]; m[2] += b[i + 2]; } return m.map(v => Math.round(v / (b.length / 3))); };

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'framecut-gif-')); out = path.join(dir, 'out'); await fs.mkdir(out);
  clip = path.join(dir, 'Gameplay.mp4'); quad = path.join(dir, 'Quadrants.mp4');
  // 6 s, 640×360, 60 fps, with a frame counter and moving detail.
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=60', '-t', '6', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', clip]);
  // Four flat colors, one per quarter: red, green / blue, white.
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=320x180:r=30', '-f', 'lavfi', '-i', 'color=0x00ff00:s=320x180:r=30', '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30', '-f', 'lavfi', '-i', 'color=white:s=320x180:r=30', '-filter_complex', '[0][1]hstack[a];[2][3]hstack[b];[a][b]vstack', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', quad]);
  // The same picture with grain, like real footage.
  noisy = path.join(dir, 'Grainy.mp4');
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', '3', '-vf', 'noise=alls=14:allf=t', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', noisy]);
  s = await startServer({ dataDir: path.join(dir, 'data') });
  src = await api('/api/gif/source', { path: clip });
});
after(async () => { await s?.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); });

test('Settings: normalising, output size, timing and loop arguments', () => {
  const st = G.normalizeSettings({ fps: 999, speed: 0, colors: 100, dither: 'x', resolution: -5, loopCount: 0 });
  assert.equal(st.fps, 50); assert.equal(st.speed, 0.25); assert.equal(st.colors, 256); assert.equal(st.dither, 'auto'); assert.equal(st.resolution, 64); assert.equal(st.loopCount, 1);
  const v = { width: 1920, height: 1080, fps: 60 };
  assert.deepEqual((({ W, H }) => [W, H])(G.outputSize(v, null, G.normalizeSettings({ resolution: 480 }))), [480, 270]);
  assert.deepEqual((({ W, H }) => [W, H])(G.outputSize(v, null, G.normalizeSettings({ resolution: 'original' }))), [1920, 1080]);
  assert.deepEqual((({ W, H }) => [W, H])(G.outputSize(v, { x: 100, y: 100, w: 200, h: 400 }, G.normalizeSettings({ resolution: 480 }))), [200, 400], 'presets never enlarge a small crop');
  assert.deepEqual((({ W, H }) => [W, H])(G.outputSize(v, null, G.normalizeSettings({ resolution: 'custom', customW: 300, lockAspect: true }))), [300, 169], 'locked: height follows the width');
  assert.deepEqual((({ W, H }) => [W, H])(G.outputSize(v, null, G.normalizeSettings({ resolution: 'custom', customW: 300, customH: 300, lockAspect: false }))), [300, 300], 'unlocked: both as typed');
  assert.deepEqual(G.cleanCrop({ x: -50, y: 2000, w: 5000, h: 100 }, v), { x: 0, y: 980, w: 1920, h: 100, full: false }, 'a crop is kept inside the frame');
  const c = G.cropForAspect(1, v); assert.deepEqual([c.x, c.y, c.w, c.h], [420, 0, 1080, 1080]);
  // Timing
  const t = (o, a = 0, b = 2) => G.timing(v, a, b, G.normalizeSettings(o));
  assert.equal(t({ fps: 20 }).frames, 40); assert.equal(t({ fps: 20, speed: 2 }).frames, 20); assert.equal(t({ fps: 20, speed: 0.5 }).frames, 80);
  assert.equal(t({ fps: 10, direction: 'pingpong' }).frames, 38, 'forward plus the way back without repeating either end');
  const loop = t({ fps: 20, seamless: true, crossfade: 0.5 }); assert.equal(loop.frames, 30); assert.equal(loop.fadeFrames, 10);
  assert.equal(t({ fps: 'source' }).fps, 50, 'GIF cannot go faster than 50 fps'); assert.equal(t({ fps: 'source' }).limited, 'format');
  const slow = t({ fps: 30, speed: 0.25 }); assert.equal(slow.fps, 15, 'slow motion has only 15 different source frames per second'); assert.equal(slow.limited, 'source');
  assert.deepEqual(G.frameDelays(20), { exact: true, lowMs: 50, highMs: 50 }); assert.deepEqual(G.frameDelays(30), { exact: false, lowMs: 30, highMs: 40 });
  assert.equal(G.frameDelays(30, 'webp').lowMs, 33);
  // Loop count as each format stores it
  const la = o => G.loopArg(G.normalizeSettings(o));
  assert.equal(la({ loop: 'infinite' }), 0); assert.equal(la({ loop: 'once' }), -1); assert.equal(la({ loop: 'count', loopCount: 3 }), 2);
  assert.equal(la({ format: 'webp', loop: 'once' }), 1); assert.equal(la({ format: 'webp', loop: 'count', loopCount: 3 }), 3);
  // Automatic optimisation and dithering
  assert.equal(G.resolveOptimize({ optimize: 'auto' }, 20, 320, 180), 'quality'); assert.equal(G.resolveOptimize({ optimize: 'auto' }, 300, 640, 360), 'balanced'); assert.equal(G.resolveOptimize({ optimize: 'auto' }, 900, 1280, 720), 'smallest');
  assert.equal(G.ditherFor({ dither: 'auto' }, 'quality'), 'floyd_steinberg'); assert.equal(G.ditherFor({ dither: 'auto' }, 'smallest'), 'bayer:bayer_scale=5'); assert.equal(G.ditherFor({ dither: 'none' }, 'quality'), 'none');
  // Presets fill in settings and stay editable
  const hq = G.applyPreset(G.GIF_DEFAULTS, G.presetById('high')); assert.equal(hq.fps, 30); assert.equal(hq.colors, 256); assert.equal(hq.preset, 'high');
  const small = G.applyPreset(hq, G.presetById('small')); assert.equal(small.fps, 15); assert.equal(small.colors, 128); assert.equal(small.resolution, 320);
  // Memory planning
  const big = G.plan({ src: v, from: 0, to: 600, crop: null, settings: { resolution: 'original', fps: 30, direction: 'reverse' } });
  assert.ok(G.memoryPlan(big).twoPass && G.memoryPlan(big).tooBig, 'ten minutes of 1080p cannot be reversed in memory');
  assert.ok(!G.memoryPlan(G.plan({ src: v, from: 0, to: 4, crop: null, settings: { resolution: 480, fps: 20, direction: 'reverse' } })).tooBig);
  // Times and names
  assert.equal(G.parseClock('1:02:03.5'), 3723.5); assert.equal(G.parseClock('2:03.25'), 123.25); assert.equal(G.parseClock('75'), 75); assert.equal(G.parseClock('abc'), null); assert.equal(G.parseClock('1:2:3:4'), null);
  assert.equal(G.clock(3723.5), '1:02:03.500'); assert.equal(G.clock(63.25), '1:03.250');
  assert.equal(G.autoName('Boss fight: final?.mkv', 3723.4, 3728), 'Boss fight final 01h02m03s 4.6s');
});

test('Size search: steps follow measured sizes, respect what is kept, and stop at the floors', () => {
  const base = { src: { width: 1280, height: 720, fps: 60 }, from: 0, to: 6, crop: null };
  // A stand-in for the encoder: size grows with pixels, frames and colors.
  const model = p => p.frames * p.W * p.H * 0.2 * (Math.log2(p.colors) / 8) * (p.mode === 'smallest' ? 0.85 : 1);
  const search = (settings, cap) => {
    const p0 = G.plan({ ...base, settings }); let adjust = {}, steps = 0, p = p0, bytes = model(p0);
    while (bytes > cap && steps < 8) { const next = G.nextSizeStep(p0, { adjust, bytes }, cap); if (!next) return { p, bytes, steps, floors: true }; adjust = next; p = G.plan({ ...base, settings, adjust }); bytes = model(p); steps++; }
    return { p, p0, bytes, steps, floors: false };
  };
  const st = { resolution: 640, fps: 30, colors: 256, optimize: 'quality' };
  const keepRes = search({ ...st, targetKeep: 'resolution' }, 6e6);
  assert.ok(keepRes.bytes <= 6e6 && keepRes.steps <= 4, `fits in a few steps (${keepRes.steps})`);
  assert.equal(keepRes.p.W, 640, 'resolution is kept while frame rate and colors can still give');
  assert.ok(keepRes.p.fps < 30 || keepRes.p.colors < 256);
  const keepFps = search({ ...st, targetKeep: 'fps' }, 6e6);
  assert.equal(keepFps.p.fps, 30, 'frame rate is kept while resolution and colors can still give'); assert.ok(keepFps.p.W < 640 || keepFps.p.colors < 256);
  const keepColors = search({ ...st, targetKeep: 'colors' }, 6e6);
  assert.equal(keepColors.p.colors, 256, 'colors are kept while frame rate and resolution can still give');
  const tiny = search({ ...st, targetKeep: 'resolution' }, 2000);
  assert.ok(tiny.floors, 'an impossible limit ends at the floors instead of looping');
  assert.ok(tiny.p.W >= 96 && tiny.p.fps >= 5 && tiny.p.colors >= 32);
  // Easing back only when there is real room, and never past the original
  const p0 = G.plan({ ...base, settings: st });
  assert.equal(G.easeBack(p0, { scale: 0.5 }, 9e6, 10e6), null);
  const eased = G.easeBack(p0, { scale: 0.5 }, 4e6, 10e6); assert.ok(eased.scale > 0.5 && eased.scale <= 1);
});

test('Source: opened in place and probed, with frames on request', async () => {
  assert.equal(src.width, 640); assert.equal(src.height, 360); assert.equal(src.fps, 60); assert.ok(Math.abs(src.duration - 6) < 0.1); assert.equal(src.playable, true); assert.equal(src.vfr, false);
  assert.equal((await api('/api/gif/source', { path: clip })).id, src.id, 'opening the same file again gives the same source');
  assert.equal((await api('/api/media')).length, 0, 'the library is not touched: no proxy, waveform or filmstrip is made');
  const range = await fetch(s.url + src.url, { headers: { Range: 'bytes=0-99' } }); assert.equal(range.status, 206, 'the source is streamed with range requests');
  for (const mode of ['key', 'exact']) { const r = await fetch(`${s.url}/api/gif/source/${src.id}/frame?t=2.5&h=54&mode=${mode}`); assert.equal(r.status, 200); const b = Buffer.from(await r.arrayBuffer()); assert.ok(b[0] === 0xFF && b[1] === 0xD8, 'a JPEG frame'); }
  await assert.rejects(api('/api/gif/source', { path: path.join(dir, 'nope.mp4') }), /not found/i);
  const audio = path.join(dir, 'tone.wav'); await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', audio]);
  await assert.rejects(api('/api/gif/source', { path: audio }), /no video/i);
  const broken = path.join(dir, 'broken.mp4'); await fs.writeFile(broken, (await fs.readFile(clip)).subarray(0, 3000));
  await assert.rejects(api('/api/gif/source', { path: broken }), /could not be opened/i, 'a truncated file is refused with a reason');
  const junk = path.join(dir, 'junk.mkv'); await fs.writeFile(junk, Buffer.alloc(5000, 7));
  await assert.rejects(api('/api/gif/source', { path: junk }), /could not be opened|no video/i);
});

test('Export: the file matches the settings (size, frames, delays, loop)', async () => {
  const r = await make({ resolution: 320, fps: 20, colors: 256 });
  const g = await inspectGif(r.output);
  assert.deepEqual([g.width, g.height, g.frames], [320, 180, 20]); assert.equal(g.duration, 1); assert.deepEqual(g.delayMs, [{ ms: 50, count: 20 }]);
  assert.equal(g.loop, 0, 'loops forever'); assert.equal(r.bytes, (await fs.stat(r.output)).size, 'the reported size is the file on disk');
  assert.deepEqual([r.width, r.height, r.frames, r.fps], [320, 180, 20, 20]);
  assert.ok(!fss.readdirSync(out).some(f => f.includes('framecut-part')), 'no temporary file is left next to the GIF');
  // 30 fps cannot be stored exactly: 30 ms and 40 ms frames that average 30 fps
  const thirty = await inspectGif((await make({ resolution: 320, fps: 30 })).output);
  assert.equal(thirty.frames, 30); assert.equal(thirty.duration, 1); assert.deepEqual(thirty.delayMs.map(d => d.ms).sort(), [30, 40]);
  // 50 fps is the ceiling and is exact
  const fifty = await inspectGif((await make({ resolution: 320, fps: 50 })).output); assert.equal(fifty.frames, 50); assert.deepEqual(fifty.delayMs, [{ ms: 20, count: 50 }]);
});

test('Export: every setting changes the output as it says', async () => {
  const base = { resolution: 320, fps: 10 };
  const std = await make(base);
  // Colors: the palette holds at most that many
  for (const colors of [32, 64, 128]) { const g = await inspectGif((await make({ ...base, colors })).output); assert.ok(g.globalColors <= colors && g.globalColors > colors / 2, `${colors} colors → ${g.globalColors}`); }
  // Loop
  assert.equal((await inspectGif((await make({ ...base, loop: 'once' })).output)).loop, null, 'play once: no loop block');
  assert.equal((await inspectGif((await make({ ...base, loop: 'count', loopCount: 3 })).output)).loop, 2, 'play 3 times: 2 repeats');
  // Speed
  const fast = await make({ ...base, speed: 2 }); assert.equal(fast.frames, 5); assert.equal(fast.duration, 0.5);
  const slowmo = await make({ ...base, speed: 0.5 }); assert.equal(slowmo.frames, 20); assert.equal(slowmo.duration, 2);
  // Direction
  const rev = await make({ ...base, direction: 'reverse' }); assert.equal(rev.frames, 10);
  assert.ok(diff(await frame(rev.output, 0), await frame(std.output, 9)) < 6, 'reverse starts on the last frame');
  assert.ok(diff(await frame(rev.output, 9), await frame(std.output, 0)) < 6, 'reverse ends on the first frame');
  assert.ok(diff(await frame(rev.output, 0), await frame(std.output, 0)) > 6, 'and really is a different order');
  const pp = await make({ ...base, direction: 'pingpong' }); assert.equal(pp.frames, 18); assert.equal(pp.duration, 1.8);
  assert.ok(diff(await frame(pp.output, 9), await frame(std.output, 9)) < 6, 'ping-pong turns at the last frame');
  assert.ok(diff(await frame(pp.output, 17), await frame(std.output, 1)) < 6, 'and ends one frame before the start, so the loop does not stutter');
  // Seamless loop: shorter by the blend, and the last frame leads into the first
  const loop = await make({ ...base, fps: 20, seamless: true, crossfade: 0.25 }, { from: 1, to: 3 });
  assert.equal(loop.frames, 35); assert.equal(loop.duration, 1.75);
  assert.ok(diff(await frame(loop.output, 0), await frame(std.output, 0)) > 6, 'it starts after the blended part, not on the first frame');
  // The blend also applies to a reversed clip: same shortening, and the end is a mix, not a plain source frame
  const revLoop = await make({ ...base, fps: 20, direction: 'reverse', seamless: true, crossfade: 0.25 }, { from: 1, to: 3 });
  assert.equal(revLoop.frames, 35); assert.equal(revLoop.duration, 1.75);
  const revPlain = await make({ ...base, fps: 20, direction: 'reverse' }, { from: 1, to: 3 });
  assert.ok(diff(await frame(revLoop.output, 0), await frame(revPlain.output, 5)) < 6, 'reversed: starts five frames in, after the blended part');
  assert.ok(diff(await frame(revLoop.output, 32), await frame(revPlain.output, 37)) > 3, 'reversed: the last frames are blended with the opening ones');
  // Frame accuracy: the first and last GIF frames are the source frames at the start and end of the selection
  const exact = await make({ resolution: 'original', fps: 'source', speed: 1 }, { from: 1.25, to: 1.75 }); // 60 fps source → capped to 50
  const native = await make({ resolution: 'original', fps: 30 }, { from: 2, to: 3 }); assert.equal(native.frames, 30); assert.ok(exact.frames === 25);
  const srcFrame = async i => (await run(ffmpeg, ['-v', 'error', '-i', clip, '-vf', `select='eq(n\\,${i})',scale=64:36`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' })).out;
  // Of the source frames around the expected one, the expected one is the closest match (dithering keeps the difference above zero).
  const closest = async (gifFrame, around) => { const g = await frame(native.output, gifFrame), d = {}; for (let i = around - 2; i <= around + 2; i++) d[i] = +diff(g, await srcFrame(i)).toFixed(2); return { best: +Object.keys(d).sort((a, b) => d[a] - d[b])[0], d }; };
  const first = await closest(0, 120); assert.equal(first.best, 120, 'frame 0 is source frame 120 (2.000 s): ' + JSON.stringify(first.d));
  const mid = await closest(15, 150); assert.equal(mid.best, 150, 'frame 15 is source frame 150 (2.500 s): ' + JSON.stringify(mid.d));
  const last = await closest(29, 178); assert.equal(last.best, 178, 'the last frame is source frame 178, the last one inside the selection: ' + JSON.stringify(last.d));
  // Scaling filter, dithering and optimisation each give a different file
  const bytesOf = async o => (await make({ ...base, ...o })).bytes;
  const sizes = { lanczos: std.bytes, nearest: await bytesOf({ scaler: 'nearest' }), bilinear: await bytesOf({ scaler: 'bilinear' }), bicubic: await bytesOf({ scaler: 'bicubic' }) };
  assert.equal(new Set(Object.values(sizes)).size, 4, 'four scaling filters, four different results: ' + JSON.stringify(sizes));
  const dith = { none: await bytesOf({ dither: 'none' }), bayer: await bytesOf({ dither: 'bayer' }), diffusion: await bytesOf({ dither: 'diffusion' }) };
  assert.equal(new Set(Object.values(dith)).size, 3, JSON.stringify(dith)); assert.ok(dith.none < dith.diffusion, 'no dithering compresses best');
  const opt = { quality: await bytesOf({ optimize: 'quality' }), balanced: std.bytes, smallest: await bytesOf({ optimize: 'smallest' }) };
  assert.equal(new Set(Object.values(opt)).size, 3, 'three optimisation modes, three different results: ' + JSON.stringify(opt));
  // On footage with the grain every camera and screen capture has, "smallest" is clearly the smallest.
  const N = await api('/api/gif/source', { path: noisy }), grain = {};
  for (const optimize of ['quality', 'balanced', 'smallest']) grain[optimize] = (await make({ resolution: 320, fps: 15, optimize }, { source: N, sourceId: N.id })).bytes;
  assert.ok(grain.smallest < grain.balanced * 0.9 && grain.smallest < grain.quality * 0.9, 'smallest saves at least a tenth: ' + JSON.stringify(grain));
  // Custom dimensions, with and without the aspect lock
  const custom = await make({ ...base, resolution: 'custom', customW: 200, lockAspect: true }); assert.deepEqual([custom.width, custom.height], [200, 113]);
  const stretched = await make({ ...base, resolution: 'custom', customW: 200, customH: 200, lockAspect: false }); assert.deepEqual([stretched.width, stretched.height], [200, 200]);
  const original = await make({ ...base, resolution: 'original' }); assert.deepEqual([original.width, original.height], [640, 360]);
});

test('Export: cropping keeps exactly the chosen region', async () => {
  const q = await api('/api/gif/source', { path: quad });
  const cases = [[{ x: 0, y: 0, w: 320, h: 180 }, [255, 0, 0]], [{ x: 320, y: 0, w: 320, h: 180 }, [0, 255, 0]], [{ x: 0, y: 180, w: 320, h: 180 }, [0, 0, 255]], [{ x: 320, y: 180, w: 320, h: 180 }, [255, 255, 255]]];
  for (const [crop, color] of cases) {
    const r = await make({ resolution: 'original', fps: 10 }, { source: q, sourceId: q.id, crop, from: 0, to: 1 });
    assert.deepEqual([r.width, r.height], [320, 180]);
    const m = mean(await frame(r.output, 3, '16x9')); assert.ok(m.every((v, i) => Math.abs(v - color[i]) < 30), `crop ${crop.x},${crop.y} → ${m} (expected ${color})`);
  }
  const small = await make({ resolution: 'original', fps: 10 }, { source: q, sourceId: q.id, crop: { x: 300, y: 170, w: 41, h: 21 }, from: 0, to: 1 });
  assert.deepEqual([small.width, small.height], [41, 21], 'odd-sized crops are kept to the pixel');
});

test('Export: animated WebP', async () => {
  const r = await make({ format: 'webp', resolution: 320, fps: 25, loop: 'count', loopCount: 2 });
  const w = await inspectWebp(r.output);
  assert.equal(w.animated, true); assert.deepEqual([w.width, w.height, w.frames], [320, 180, 25]); assert.equal(w.loop, 2); assert.equal(w.duration, 1); assert.deepEqual(w.delayMs, [{ ms: 40, count: 25 }]);
  const hi = await make({ format: 'webp', resolution: 320, fps: 10, optimize: 'quality' }), lo = await make({ format: 'webp', resolution: 320, fps: 10, optimize: 'smallest' });
  assert.ok(lo.bytes < hi.bytes, 'optimisation sets the WebP quality');
  const gif = await make({ resolution: 320, fps: 25 }); assert.ok(r.bytes < gif.bytes, `WebP (${r.bytes}) is smaller than the same GIF (${gif.bytes})`);
});

test('Target size: verified on the real file, and honest when it cannot be met', async () => {
  const plain = await make({ resolution: 640, fps: 30, optimize: 'quality', dither: 'diffusion' }, { from: 0, to: 4 });
  const cap = Math.round(plain.bytes * 0.3);
  for (const keep of ['resolution', 'fps', 'colors']) {
    const r = await make({ resolution: 640, fps: 30, optimize: 'quality', dither: 'diffusion', target: true, targetMB: cap / 1e6, targetKeep: keep }, { from: 0, to: 4 });
    assert.ok(r.target.met, `keep ${keep}: target met`); assert.ok(r.bytes <= cap, `keep ${keep}: ${r.bytes} ≤ ${cap}`); assert.equal(r.bytes, (await fs.stat(r.output)).size);
    assert.ok(r.bytes > cap * 0.5, `keep ${keep}: uses the room it was given (${r.bytes} of ${cap})`);
    assert.ok(r.target.attempts.length >= 2 && r.target.attempts.length <= 8); assert.ok(r.target.attempts.at(0).bytes > cap, 'the first attempt was the settings as given');
    if (keep === 'resolution') assert.equal(r.width, 640); if (keep === 'fps') assert.equal(r.fps, 30); if (keep === 'colors') assert.equal(r.colors, 256);
    assert.ok(r.target.changes.length > 0, 'it says what was changed: ' + r.target.changes.join('; '));
  }
  // A limit already met changes nothing
  const easy = await make({ resolution: 320, fps: 10, target: true, targetMB: 50 }); assert.ok(easy.target.met); assert.equal(easy.target.attempts.length, 1); assert.deepEqual(easy.target.changes, []);
  // A limit that cannot be met: the smallest real file is kept and the result says so
  const base = { src: { width: 640, height: 360, fps: 60 }, from: 0, to: 6, crop: null, settings: G.normalizeSettings({ resolution: 640, fps: 30, target: true }) };
  const file = path.join(out, 'never.gif'), never = await s.gif.encodeToFit(s.gif.source(src.id), base, 3000, file, { progress() {} });
  assert.equal(never.met, false); assert.ok(never.floors, 'everything was reduced as far as it goes');
  assert.ok(never.info.bytes > 3000 && never.info.bytes === (await fs.stat(file)).size, 'the smallest real file is what was kept');
  assert.ok(never.p.W >= 96 && never.p.fps >= 5 && never.p.colors >= 32, 'nothing goes below its floor');
  assert.ok(never.attempts.every(a => !a.fits) && never.attempts.length <= 8);
  assert.deepEqual(fss.readdirSync(out).filter(f => f.includes('never.gif.')), [], 'the other attempts are removed');
  // WebP gives up quality first
  const w = await make({ format: 'webp', resolution: 640, fps: 30, optimize: 'quality', target: true, targetMB: 0.25, targetKeep: 'resolution' }, { from: 0, to: 4 });
  assert.ok(w.target.met && w.bytes <= 250000); assert.equal(w.width, 640);
});

test('Preview: a real encode with the export settings; the export reuses it when it is the whole GIF', async () => {
  const body = { sourceId: src.id, from: 1, to: 2.5, crop: { x: 100, y: 50, w: 400, h: 300 }, settings: { ...G.GIF_DEFAULTS, resolution: 240, fps: 20, colors: 64, dither: 'bayer' } };
  const first = await api('/api/gif/preview', body); const pv = first.result || (await waitJob(first.job)).result;
  assert.equal(pv.partial, false); assert.equal(pv.actual, true); assert.deepEqual([pv.width, pv.height, pv.frames], [240, 180, 30]); assert.equal(pv.estimateBytes, pv.bytes);
  const file = Buffer.from(await (await fetch(s.url + pv.url)).arrayBuffer()); assert.equal(file.length, pv.bytes); assert.equal(file.toString('latin1', 0, 3), 'GIF');
  assert.ok((await api('/api/gif/preview', body)).result, 'the same request answers from the finished preview');
  const { job } = await api('/api/gif/export', { ...body, output: path.join(out, 'reuse.gif') }); const r = (await waitJob(job)).result;
  assert.equal(r.reused, true); assert.equal(r.bytes, pv.bytes, 'the saved file is the previewed one');
  // A long selection is previewed from its first part and the size is then an estimate
  const long = { sourceId: src.id, from: 0, to: 6, crop: null, settings: { ...G.GIF_DEFAULTS, resolution: 'original', fps: 50 } };
  const lp = await api('/api/gif/preview', long); const lpv = lp.result || (await waitJob(lp.job)).result;
  assert.equal(lpv.partial, true); assert.equal(lpv.actual, false); assert.ok(lpv.frames < 300 && lpv.sampleLen < 6); assert.ok(lpv.estimateBytes > lpv.bytes); assert.equal(lpv.fullFrames, 300);
  // A newer preview cancels the one still running
  const slow = await api('/api/gif/preview', { ...long, settings: { ...long.settings, colors: 128 } }), newer = await api('/api/gif/preview', { ...long, settings: { ...long.settings, colors: 64 } });
  assert.equal((await waitJob(slow.job)).status, 'cancelled'); assert.equal((await waitJob(newer.job)).status, 'done');
});

test('Large palettes are built in a first pass, with the same result', async () => {
  const { GifMaker } = require('../desktop/gif.cjs');
  const small = new GifMaker({ library: s.library, jobs: s.jobs, studio: s.studio, cacheDir: path.join(dir, 'twopass'), prefs: () => ({}), paletteBudget: 1000 }); await small.init();
  const open = await small.open({ path: clip }), source = small.source(open.id);
  const p = G.plan({ src: { width: 640, height: 360, fps: 60 }, from: 1, to: 2, crop: null, settings: { resolution: 320, fps: 20, optimize: 'balanced' } });
  const two = path.join(out, 'two.gif'), one = path.join(out, 'one.gif');
  const a = await small.encodeOnce(source, p, two, {}); assert.equal(a.twoPass, true);
  const b = await s.gif.encodeOnce(s.gif.source(src.id), p, one, {}); assert.equal(b.twoPass, false);
  assert.ok((await fs.readFile(two)).equals(await fs.readFile(one)), 'two passes and one pass write the same bytes');
  assert.ok(!fss.readdirSync(out).some(f => f.endsWith('.palette.png')), 'the palette image is removed');
});

test('Cancelling and failures leave nothing behind and say why', async () => {
  // Cancel a heavy export while it runs
  const output = path.join(out, 'cancel.gif');
  const { job } = await api('/api/gif/export', { sourceId: src.id, from: 0, to: 6, crop: null, settings: { ...G.GIF_DEFAULTS, resolution: 'custom', customW: 1920, fps: 50, optimize: 'quality', dither: 'diffusion' }, output });
  for (let i = 0; i < 100 && (await api('/api/jobs/' + job)).status !== 'running'; i++) await new Promise(r => setTimeout(r, 50));
  await new Promise(r => setTimeout(r, 400));
  await api('/api/jobs/' + job, undefined, 'DELETE');
  assert.equal((await waitJob(job)).status, 'cancelled');
  await new Promise(r => setTimeout(r, 300));
  assert.ok(!fss.existsSync(output), 'no GIF was written'); assert.deepEqual(fss.readdirSync(out).filter(f => f.includes('cancel')), [], 'no temporary files remain');
  // Existing file: refused until confirmed, then replaced
  const keep = path.join(out, 'keep.gif'); await make({ resolution: 240, fps: 10 }, { output: keep });
  await assert.rejects(make({ resolution: 240, fps: 10 }, { output: keep }), e => e.code === 'exists');
  const before = (await fs.stat(keep)).size; const again = await make({ resolution: 320, fps: 10 }, { output: keep, overwrite: true }); assert.notEqual(again.bytes, before);
  // Never over the source
  await assert.rejects(make({}, { output: clip.replace(/\.mp4$/, '.gif').replace('Gameplay.gif', 'Gameplay.mp4') }), /end in \.gif/);
  // A folder that cannot exist (its parent is a file)
  await assert.rejects(make({}, { output: path.join(clip, 'sub', 'x.gif') }), e => e.code === 'folder' && /can’t save to/.test(e.message));
  await assert.rejects(make({}, { output: path.join(out, 'wrong.webp') }), /end in \.gif/);
  // Selection problems
  await assert.rejects(make({}, { from: 3, to: 3 }), /Select a part/);
  // A source that disappears after it was opened
  const gone = path.join(dir, 'gone.mp4'); await fs.copyFile(clip, gone); const g = await api('/api/gif/source', { path: gone }); await fs.rm(gone);
  await assert.rejects(make({}, { source: g, sourceId: g.id }), /can no longer be found/);
  // Reversing more than fits in memory is refused up front, in words
  const { GifMaker } = require('../desktop/gif.cjs');
  await assert.rejects(s.gif.encodeOnce(s.gif.source(src.id), G.plan({ src: { width: 3840, height: 2160, fps: 60 }, from: 0, to: 600, crop: null, settings: { resolution: 'original', fps: 50, direction: 'reverse' } }), path.join(out, 'huge.gif'), {}), e => e.code === 'memory' && /backwards/.test(e.message));
  assert.ok(GifMaker);
});

test('Long and awkward sources: seeks straight to the selection; variable frame rate; other containers', async () => {
  // A 2-hour file (the 6 s clip repeated without re-encoding).
  const long = path.join(dir, 'Two hours.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-stream_loop', '1199', '-i', clip, '-c', 'copy', long]);
  const L = await api('/api/gif/source', { path: long }); assert.ok(L.duration > 7190, `duration ${L.duration}`);
  const t0 = Date.now(); const r = await make({ resolution: 320, fps: 20 }, { source: L, sourceId: L.id, from: 5400, to: 5403 }); const ms = Date.now() - t0;
  assert.equal(r.frames, 60); assert.equal(r.duration, 3); assert.ok(ms < 20000, `3 s from the 90-minute mark took ${ms} ms`);
  const tf = Date.now(); const fr = await fetch(`${s.url}/api/gif/source/${L.id}/frame?t=7000&h=54`); assert.equal(fr.status, 200); await fr.arrayBuffer(); assert.ok(Date.now() - tf < 5000, 'a thumbnail near the end is one seek');
  // Variable frame rate: irregular timestamps in, even frames out with the right total
  const vfr = path.join(dir, 'vfr.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30', '-t', '4', '-vf', "select='not(mod(n,3))+lt(mod(n,7),2)',setpts=N/30/TB*(1+0.5*sin(N/5))", '-fps_mode', 'vfr', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', vfr]);
  const V = await api('/api/gif/source', { path: vfr });
  const rv = await make({ resolution: 'original', fps: 10 }, { source: V, sourceId: V.id, from: 0.5, to: 2.5 });
  assert.equal(rv.frames, 20); assert.equal(rv.duration, 2); assert.deepEqual(rv.delayMs, [{ ms: 100, count: 20 }]);
  // Other codecs and containers
  for (const [name, args] of [['clip.webm', ['-c:v', 'libvpx-vp9', '-b:v', '1M', '-deadline', 'realtime']], ['clip.avi', ['-c:v', 'mpeg4', '-q:v', '5']], ['clip.mov', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']], ['clip.wmv', ['-c:v', 'wmv2', '-b:v', '2M']], ['clip.mkv', ['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']]]) {
    const file = path.join(dir, name); await run(ffmpeg, ['-y', '-v', 'error', '-i', clip, '-t', '3', '-an', ...args, file]);
    const S = await api('/api/gif/source', { path: file }); const g = await make({ resolution: 240, fps: 10 }, { source: S, sourceId: S.id });
    assert.deepEqual([g.width, g.height, g.frames], [240, 135, 10], name);
    assert.equal(g.hwaccel, null, name + ' is decoded by the processor');
    if (name.endsWith('.wmv') || name.endsWith('.avi')) {
      assert.equal(S.playable, false, name + ' needs a playback copy');
      const w = await api('/api/gif/window', { sourceId: S.id, from: 0, to: 3 }); const res = w.result || (await waitJob(w.job)).result;
      assert.equal(res.from, 0); assert.equal((await fetch(s.url + res.url, { headers: { Range: 'bytes=0-9' } })).status, 206, 'the playback copy of the stretch is served');
    }
  }
  // The graphics card is only asked for AV1, and resizes there only an uncropped picture being made smaller
  const v4k = { width: 3840, height: 2160, fps: 60 }, hp = (o, crop = null) => G.plan({ src: v4k, from: 0, to: 2, crop, settings: o });
  assert.equal(G.hardwarePath(hp({ resolution: 640 }), 'h264'), null); assert.equal(G.hardwarePath(hp({ resolution: 640 }), 'hevc'), null);
  assert.equal(G.hardwarePath(hp({ resolution: 640 }), 'av1'), 'cuda-scale'); assert.equal(G.hardwarePath(hp({ resolution: 640 }, { x: 0, y: 0, w: 800, h: 800 }), 'av1'), 'cuda'); assert.equal(G.hardwarePath(hp({ resolution: 'original' }), 'av1'), 'cuda');
  assert.match(G.filterGraph(hp({ resolution: 640 }), 'single', 'cuda-scale'), /scale_cuda=640:360:interp_algo=lanczos:format=nv12,hwdownload,format=nv12/);
  // A very short GIF: two frames
  const shortest = await make({ resolution: 240, fps: 20 }, { from: 2, to: 2.1 }); assert.equal(shortest.frames, 2); assert.equal(shortest.duration, 0.1);
});
