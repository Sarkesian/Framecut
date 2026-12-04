// Make GIF: settings, output geometry and timing, and the FFmpeg command for a GIF / animated WebP.
// One builder is shared by the preview, the export and the target-size search, so what the preview shows
// is produced by exactly the arguments the export uses.

export const GIF_FPS = { min: 5, max: 50 };   // browsers slow down frames shorter than 20 ms, so 50 fps is the ceiling
export const GIF_SPEED = { min: 0.25, max: 4 };
export const GIF_COLORS = [32, 64, 128, 256];
export const GIF_SIDES = [240, 320, 480, 640, 800, 1080]; // long edge, in pixels
export const GIF_ASPECTS = [['original', 'Original'], ['1:1', '1:1'], ['16:9', '16:9'], ['9:16', '9:16'], ['4:3', '4:3'], ['21:9', '21:9'], ['custom', 'Custom'], ['free', 'Free']];
export const GIF_TARGETS = [2, 5, 10, 20, 50];
const MAX_SIDE = 8192, MIN_SIDE = 8;

export const GIF_DEFAULTS = {
  format: 'gif', preset: 'balanced',
  resolution: 480, customW: 480, customH: 270, lockAspect: true, customSide: 'w',
  fps: 20, speed: 1, loop: 'infinite', loopCount: 3,
  colors: 256, dither: 'auto', scaler: 'lanczos', direction: 'normal', optimize: 'auto',
  target: false, targetMB: 10, targetKeep: 'resolution',
  seamless: false, crossfade: 0.5, hardware: true,
};
// One-click starting points. They fill in the controls; nothing is locked afterwards.
export const GIF_PRESETS = [
  { id: 'high', name: 'High quality', hint: '256 colors · 30 fps · best palette', set: { colors: 256, fps: 30, resolution: 720, scaler: 'lanczos', optimize: 'quality', dither: 'diffusion' } },
  { id: 'balanced', name: 'Balanced', hint: '256 colors · 20 fps · efficient', set: { colors: 256, fps: 20, resolution: 480, scaler: 'lanczos', optimize: 'balanced', dither: 'auto' } },
  { id: 'small', name: 'Small file', hint: '128 colors · 15 fps · reduced size', set: { colors: 128, fps: 15, resolution: 320, scaler: 'bicubic', optimize: 'smallest', dither: 'auto' } },
  { id: 'gameplay', name: 'Gameplay showcase', hint: '256 colors · 30 fps · crisp UI, loops forever', set: { colors: 256, fps: 30, resolution: 640, scaler: 'lanczos', optimize: 'quality', dither: 'bayer', loop: 'infinite' } },
];
// What a saved preset remembers: the look of the output, not where it goes or how big it may be.
export const PRESET_KEYS = ['format', 'resolution', 'customW', 'customH', 'lockAspect', 'customSide', 'fps', 'speed', 'loop', 'loopCount', 'colors', 'dither', 'scaler', 'direction', 'optimize', 'seamless', 'crossfade'];

const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pick = (v, list, d) => (list.includes(v) ? v : d);
const fmt = n => String(+(+n).toFixed(4));

export function normalizeSettings(raw = {}) {
  const s = { ...GIF_DEFAULTS, ...raw };
  s.format = pick(s.format, ['gif', 'webp'], 'gif');
  s.resolution = s.resolution === 'original' || s.resolution === 'custom' ? s.resolution : clamp(Math.round(num(s.resolution, 480)), 64, MAX_SIDE);
  s.customW = clamp(Math.round(num(s.customW, 480)), MIN_SIDE, MAX_SIDE); s.customH = clamp(Math.round(num(s.customH, 270)), MIN_SIDE, MAX_SIDE);
  s.lockAspect = s.lockAspect !== false; s.customSide = s.customSide === 'h' ? 'h' : 'w';
  s.fps = s.fps === 'source' ? 'source' : clamp(+num(s.fps, 20).toFixed(2), GIF_FPS.min, GIF_FPS.max);
  s.speed = clamp(+num(s.speed, 1).toFixed(3), GIF_SPEED.min, GIF_SPEED.max);
  s.loop = pick(s.loop, ['infinite', 'once', 'count'], 'infinite'); s.loopCount = clamp(Math.round(num(s.loopCount, 3)), 1, 1000);
  s.colors = pick(+s.colors, GIF_COLORS, 256);
  s.dither = pick(s.dither, ['auto', 'none', 'bayer', 'diffusion'], 'auto');
  s.scaler = pick(s.scaler, ['nearest', 'bilinear', 'bicubic', 'lanczos'], 'lanczos');
  s.direction = pick(s.direction, ['normal', 'reverse', 'pingpong'], 'normal');
  s.optimize = pick(s.optimize, ['auto', 'quality', 'balanced', 'smallest'], 'auto');
  s.target = !!s.target; s.targetMB = clamp(num(s.targetMB, 10), 0.05, 100000); s.targetKeep = pick(s.targetKeep, ['resolution', 'fps', 'colors'], 'resolution');
  s.seamless = !!s.seamless; s.crossfade = clamp(num(s.crossfade, 0.5), 0.05, 10);
  s.hardware = s.hardware !== false;
  return s;
}
export const presetById = (id, user = []) => GIF_PRESETS.find(p => p.id === id) || user.find(p => p.id === id) || null;
export function applyPreset(settings, preset) { return normalizeSettings({ ...settings, ...preset.set, preset: preset.id }); }

// ---------- Geometry ----------
// The crop is kept in source pixels: { x, y, w, h }. No crop means the whole frame.
export function cleanCrop(crop, src) {
  const W = Math.max(2, Math.round(src.width || 0)), H = Math.max(2, Math.round(src.height || 0));
  if (!crop) return { x: 0, y: 0, w: W, h: H, full: true };
  const w = clamp(Math.round(num(crop.w, W)), 2, W), h = clamp(Math.round(num(crop.h, H)), 2, H);
  const x = clamp(Math.round(num(crop.x, 0)), 0, W - w), y = clamp(Math.round(num(crop.y, 0)), 0, H - h);
  return { x, y, w, h, full: x === 0 && y === 0 && w === W && h === H };
}
export function aspectValue(id, src, custom) {
  if (id === 'original') return src.width / src.height;
  if (id === 'custom') { const a = num(custom?.w, 0), b = num(custom?.h, 0); return a > 0 && b > 0 ? a / b : null; }
  const m = /^(\d+):(\d+)$/.exec(id || ''); return m ? +m[1] / +m[2] : null;
}
// The largest centered rectangle of a given shape inside the frame.
export function cropForAspect(ratio, src) {
  if (!ratio) return cleanCrop(null, src);
  let w = src.width, h = Math.round(w / ratio);
  if (h > src.height) { h = src.height; w = Math.round(h * ratio); }
  return cleanCrop({ x: Math.round((src.width - w) / 2), y: Math.round((src.height - h) / 2), w, h }, src);
}
// Output size in pixels. `scale` (0–1] is the extra reduction a size limit may ask for.
export function outputSize(src, crop, settings, scale = 1) {
  const c = cleanCrop(crop, src), s = settings;
  let W = c.w, H = c.h;
  if (s.resolution === 'custom') {
    if (s.lockAspect) { if (s.customSide === 'h') { H = s.customH; W = H * c.w / c.h; } else { W = s.customW; H = W * c.h / c.w; } }
    else { W = s.customW; H = s.customH; }
  } else if (s.resolution !== 'original') { const k = Math.min(1, s.resolution / Math.max(c.w, c.h)); W = c.w * k; H = c.h * k; } // presets never enlarge
  W = clamp(Math.round(W * scale), MIN_SIDE, MAX_SIDE); H = clamp(Math.round(H * scale), MIN_SIDE, MAX_SIDE);
  return { W, H, crop: c, scaled: W !== c.w || H !== c.h, enlarged: W > c.w || H > c.h };
}

// ---------- Timing ----------
// GIF stores each frame's time in whole hundredths of a second, so only frame rates that divide 100 are
// exact (50, 25, 20, 10, 5…). Others are written as a mix of two neighbouring delays that averages out.
export function frameDelays(fps, format = 'gif') {
  const unit = format === 'gif' ? 10 : 1, ms = 1000 / fps, lo = Math.floor(ms / unit + 1e-9) * unit, exact = Math.abs(ms - lo) < 1e-6;
  return { exact, lowMs: lo, highMs: exact ? lo : lo + unit };
}
// from/to are source seconds. `fpsOverride` is used by the size search.
export function timing(src, from, to, settings, fpsOverride) {
  const s = settings, len = Math.max(0, to - from), play = len / s.speed;
  const srcFps = src.fps > 0 ? src.fps : 30;
  const unique = srcFps * s.speed; // distinct source frames available per second of output
  const asked = fpsOverride || (s.fps === 'source' ? srcFps : s.fps);
  const cap = s.format === 'gif' ? GIF_FPS.max : 60;
  let fps = Math.min(asked, cap, unique), limited = null;
  if (fps < asked - 1e-6) limited = unique <= Math.min(asked, cap) ? 'source' : 'format';
  fps = Math.max(1, +fps.toFixed(3));
  const base = Math.max(1, Math.round(play * fps + 1e-6));
  let frames = base, fadeFrames = 0;
  if (s.direction === 'pingpong') frames = base > 2 ? 2 * base - 2 : base;
  else if (s.seamless && base >= 4) { fadeFrames = clamp(Math.round(s.crossfade * fps), 1, Math.floor((base - 1) / 2)); frames = base - fadeFrames; }
  return { len, fps, asked, limited, baseFrames: base, frames, fadeFrames, duration: frames / fps, delays: frameDelays(fps, s.format) };
}

// ---------- Encoding choices ----------
// "Automatic" picks by how much picture there is to store: small outputs can afford the best palette,
// large ones get the settings that keep the file reasonable.
export function resolveOptimize(settings, frames, W, H) {
  if (settings.optimize !== 'auto') return settings.optimize;
  const load = frames * W * H;
  return load <= 25e6 ? 'quality' : load <= 150e6 ? 'balanced' : 'smallest';
}
export function ditherFor(settings, mode) {
  const d = settings.dither === 'auto' ? (mode === 'quality' ? 'diffusion' : 'bayer') : settings.dither;
  if (d === 'none') return 'none';
  if (d === 'bayer') return `bayer:bayer_scale=${{ quality: 2, balanced: 3, smallest: 5 }[mode]}`;
  return mode === 'quality' ? 'floyd_steinberg' : 'sierra2_4a';
}
export const webpQuality = mode => ({ quality: 90, balanced: 75, smallest: 55 })[mode];
// GIF: 0 loops forever, -1 writes no loop block (plays once), N repeats N more times after the first play.
// WebP: 0 loops forever, N plays N times.
export function loopArg(settings) {
  if (settings.loop === 'infinite') return 0;
  const plays = settings.loop === 'once' ? 1 : settings.loopCount;
  return settings.format === 'gif' ? (plays <= 1 ? -1 : plays - 1) : plays;
}
export const plays = settings => (settings.loop === 'infinite' ? Infinity : settings.loop === 'once' ? 1 : settings.loopCount);

const SCALE_FLAGS = { nearest: 'neighbor', bilinear: 'bilinear', bicubic: 'bicubic', lanczos: 'lanczos' };

// Everything one encode needs, resolved from the user's settings. `adjust` carries the size search's
// reductions: { scale, fps, colors, lean, webpQ }.
export function plan({ src, from, to, crop, settings, adjust = {} }) {
  const s0 = normalizeSettings(settings);
  const s = { ...s0, ...(adjust.colors ? { colors: adjust.colors } : {}), ...(adjust.lean ? { optimize: 'smallest', dither: s0.dither === 'none' ? 'none' : 'bayer' } : {}) };
  const t = timing(src, from, to, s, adjust.fps), g = outputSize(src, crop, s, adjust.scale || 1);
  const mode = resolveOptimize(s, t.frames, g.W, g.H);
  return {
    settings: s, from, to, src, ...g, ...t, mode, dither: ditherFor(s, mode), colors: s.colors, loop: loopArg(s),
    webpQ: s.format === 'webp' ? clamp(Math.round(adjust.webpQ ?? webpQuality(mode)), 1, 100) : null,
    // Frames the filters must hold in memory at once (see memoryPlan).
    paletteBytes: s.format === 'gif' ? t.frames * g.W * g.H * 4 : 0,
    reverseBytes: s.direction === 'normal' ? 0 : t.baseFrames * g.W * g.H * 1.5,
  };
}
// The palette is normally made and applied in one FFmpeg run, which keeps every frame in memory until the
// palette is known. Past the budget it is made in a first pass instead (the source is decoded twice).
// Reversing always needs the whole clip in memory; past the limit it is refused rather than attempted.
export function memoryPlan(p, { budget = 1.2e9, limit = 6e9 } = {}) {
  return { twoPass: p.paletteBytes > budget, reverseBytes: p.reverseBytes, tooBig: p.reverseBytes > limit, limit };
}

// The picture chain shared by every pass: time → frame rate → crop → size → direction → loop blend.
// Frame rate comes first so discarded frames are never cropped or scaled.
function pictureChain(p, hw) {
  const s = p.settings, c = p.crop, out = [];
  out.push(s.speed === 1 ? 'setpts=PTS-STARTPTS' : `setpts=(PTS-STARTPTS)/${fmt(s.speed)}`);
  // The frame count is capped at the planned one: a variable-frame-rate source whose last frame is held
  // long would otherwise run one frame over.
  out.push(`fps=fps=${fmt(p.fps)}:round=near`, `trim=end_frame=${p.baseFrames}`);
  if (hw === 'cuda-scale') out.push(`scale_cuda=${p.W}:${p.H}:interp_algo=${s.scaler}:format=nv12`, 'hwdownload', 'format=nv12'); // resized on the graphics card; only the small frames come back
  else {
    if (!c.full) out.push(`crop=${c.w}:${c.h}:${c.x}:${c.y}`);
    if (p.scaled) out.push(`scale=${p.W}:${p.H}:flags=${SCALE_FLAGS[s.scaler]}${s.scaler === 'nearest' ? '' : '+accurate_rnd+full_chroma_int'}`);
  }
  out.push('setsar=1');
  if (p.mode === 'smallest') out.push('hqdn3d=1.5:1.5:6:6'); // steadies flat areas so unchanged pixels can be skipped
  let chain = `[0:v]${out.join(',')}`;
  const cfr = `setpts=N/(${fmt(p.fps)}*TB)`;
  if (s.direction === 'reverse') chain += `,reverse,${cfr}`;
  else if (s.direction === 'pingpong' && p.baseFrames > 2) chain += `,split[fwd][bk0];[bk0]select='gt(n\\,0)',reverse,select='gt(n\\,0)',${cfr}[bk];[fwd][bk]concat=n=2:v=1:a=0`;
  if (p.fadeFrames > 0) { // normal or reverse (timing() gives ping-pong no blend: it already loops cleanly)
    // Blend the end of the clip into its beginning: the output starts after the blended part and ends on it.
    const d = p.fadeFrames / p.fps, total = p.baseFrames / p.fps;
    chain += `,split[lp0][lp1];[lp0]trim=start=${fmt(d)},setpts=PTS-STARTPTS[body];[lp1]trim=end=${fmt(d)},setpts=PTS-STARTPTS[head];[body][head]xfade=transition=fade:duration=${fmt(d)}:offset=${fmt(total - 2 * d)}`;
  }
  return chain;
}
const paletteGen = p => `palettegen=max_colors=${p.colors}:stats_mode=${p.mode === 'quality' ? 'full' : 'diff'}`;
const paletteUse = p => `paletteuse=dither=${p.dither}:diff_mode=rectangle`;

// pass: 'single' (default), 'palette' (first of two: writes the palette image) or 'apply' (second of two).
export function filterGraph(p, pass = 'single', hw = null) {
  const chain = pictureChain(p, hw);
  if (p.settings.format === 'webp') return chain;
  if (pass === 'palette') return `${chain},${paletteGen(p)}`;
  if (pass === 'apply') return `${chain}[pic];[pic][1:v]${paletteUse(p)}`;
  return `${chain},split[pa][pb];[pa]${paletteGen(p)}[pal];[pb][pal]${paletteUse(p)}`;
}
// Seeks to the selection before decoding, so a few seconds of a multi-hour file cost a few seconds of work.
// hwaccel: null (software), 'cuda' (NVIDIA decodes, frames come back full size) or 'cuda-scale' (NVIDIA
// decodes and resizes; see hardwarePath).
export function inputArgs(p, input, { hwaccel = null } = {}) {
  const hw = hwaccel === 'cuda-scale' ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'] : hwaccel === 'cuda' ? ['-hwaccel', 'cuda'] : [];
  return [...hw, '-ss', fmt(p.from), '-t', fmt(p.len), '-i', input];
}
// Where NVIDIA decoding pays off, from measurements on 4K60 sources (docs/make-gif.md). Making the GIF
// itself (palette, dithering, LZW) is CPU work and takes most of the time, so faster decoding only shows
// when decoding is the slow part: that is AV1 (about 15× slower in software). H.264 and HEVC made no
// measurable difference end to end and stay on the processor. Resizing on the card needs an uncropped
// picture that is being made smaller; otherwise the card only decodes.
export function hardwarePath(p, vcodec) {
  if (vcodec !== 'av1') return null;
  return p.crop.full && p.scaled && !p.enlarged ? 'cuda-scale' : 'cuda';
}
export function encodeArgs(p, input, output, { pass = 'single', palette = null, hwaccel = null } = {}) {
  const head = ['-hide_banner', '-y', '-v', 'error', '-nostdin', ...inputArgs(p, input, { hwaccel })];
  if (pass === 'palette') return [...head, '-filter_complex', filterGraph(p, 'palette', hwaccel), '-an', '-sn', '-dn', '-frames:v', '1', '-update', '1', '-f', 'image2', '-c:v', 'png', palette];
  const body = [...head, ...(pass === 'apply' ? ['-i', palette] : []), '-filter_complex', filterGraph(p, pass, hwaccel), '-an', '-sn', '-dn', '-progress', 'pipe:1'];
  if (p.settings.format === 'webp') return [...body, '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', String(p.webpQ), '-compression_level', p.mode === 'smallest' ? '6' : '4', '-loop', String(p.loop), '-f', 'webp', output];
  return [...body, '-c:v', 'gif', '-loop', String(p.loop), '-f', 'gif', output];
}

// ---------- Size ----------
// A rough figure for before anything has been encoded. A preview replaces it with a measured one.
export function roughBytes(p) {
  const px = p.frames * p.W * p.H;
  if (p.settings.format === 'webp') return Math.round(px * 0.035 * (p.webpQ / 75) ** 1.4 + 2000);
  // Bytes per pixel per frame, as measured on detailed 4K gameplay (flat screen recordings come out far smaller).
  const perDither = p.dither === 'none' ? 0.4 : p.dither.startsWith('bayer') ? 0.45 : 0.5;
  return Math.round(px * perDither * (Math.log2(p.colors) / 8) * (p.mode === 'smallest' ? 0.8 : 1) + 800 + p.frames * 20);
}

// Fitting under a size limit: each step is decided from the size the previous encode really had.
// What is given up, in order, is everything except what the user asked to keep, and that last.
const HALVE = 0.82, FPS_EXP = 0.9, SCALE_EXP = 1.8; // how the size responds to each change (first guess; every step is re-measured)
export function sizeFloors(p0, phase) {
  const long = Math.max(p0.W, p0.H), webp = p0.settings.format === 'webp';
  return phase === 'soft'
    ? { colors: webp ? 55 : Math.min(p0.colors, 64), fps: Math.min(p0.fps, Math.max(10, p0.fps / 2)), scale: Math.min(1, Math.max(0.5, 160 / long)) }
    : { colors: webp ? 25 : 32, fps: Math.min(p0.fps, GIF_FPS.min), scale: Math.min(1, Math.max(0.15, 96 / long)) };
}
// p0: the plan as the user set it. last: { adjust, bytes } of the newest encode. Returns the next adjust,
// or null when nothing more can be reduced.
export function nextSizeStep(p0, last, capBytes) {
  const webp = p0.settings.format === 'webp', keep = p0.settings.targetKeep;
  const cur = { scale: 1, fps: p0.fps, colors: webp ? p0.webpQ : p0.colors, lean: false, ...last.adjust, ...(webp && last.adjust.webpQ ? { colors: last.adjust.webpQ } : {}) };
  let need = capBytes * 0.94 / last.bytes; if (need >= 1) return null;
  // How much of the reduction the previous step expected did it really deliver? Content differs a lot
  // (flat screen recordings shrink far less with resolution than film does), so later steps ask for
  // proportionally more or less.
  const { from: before, expect } = last.adjust;
  if (before > 0 && expect > 0 && expect < before && last.bytes < before) need **= 1 / clamp(Math.log(before / last.bytes) / Math.log(before / expect), 0.35, 1.5);
  const asked = need;
  const next = { ...cur }; let changed = false;
  if (!webp && !cur.lean) { next.lean = true; changed = true; need /= 0.85; }
  const order = ['colors', 'fps', 'resolution'].filter(k => k !== keep).concat(keep);
  const reduce = (knob, floors) => {
    if (need >= 0.995) return; // close enough: rounding must not spill into the next thing to give up
    if (knob === 'colors' && webp) { const q = Math.max(floors.colors, Math.round(next.colors * need ** (1 / 1.4))); if (q < next.colors) { need /= (q / next.colors) ** 1.4; next.colors = q; changed = true; } }
    else if (knob === 'colors') { while (need < 0.995 && next.colors / 2 >= floors.colors) { next.colors /= 2; need /= HALVE; changed = true; } }
    else if (knob === 'fps') { const f = Math.max(floors.fps, +(next.fps * need ** (1 / FPS_EXP)).toFixed(2)); if (f < next.fps - 0.01) { need /= (f / next.fps) ** FPS_EXP; next.fps = f; changed = true; } }
    else { const k = Math.max(floors.scale, +(next.scale * need ** (1 / SCALE_EXP)).toFixed(4)); if (k < next.scale - 0.001) { need /= (k / next.scale) ** SCALE_EXP; next.scale = k; changed = true; } }
  };
  const soft = sizeFloors(p0, 'soft'), hard = sizeFloors(p0, 'hard');
  for (const k of order.slice(0, 2)) reduce(k, soft);
  for (const k of order.slice(0, 2)) reduce(k, hard);
  reduce(keep, soft); reduce(keep, hard);
  if (!changed) return null;
  const { colors, ...rest } = next;
  // from/expect: what this step started from and what it is expected to reach (read by the next step).
  Object.assign(rest, { from: last.bytes, expect: Math.round(last.bytes * asked / need) });
  return webp ? { ...rest, webpQ: colors } : { ...rest, colors };
}
// After a result that fits with room to spare, how far the last continuous reduction can be taken back.
export function easeBack(p0, adjust, bytes, capBytes) {
  if (bytes > capBytes * 0.8) return null;
  const room = capBytes * 0.93 / bytes;
  if ((adjust.scale || 1) < 1) { const k = Math.min(1, +((adjust.scale) * room ** (1 / SCALE_EXP)).toFixed(4)); return k > adjust.scale + 0.02 ? { ...adjust, scale: k } : null; }
  if (adjust.fps && adjust.fps < p0.fps) { const f = Math.min(p0.fps, +(adjust.fps * room ** (1 / FPS_EXP)).toFixed(2)); return f > adjust.fps + 0.4 ? { ...adjust, fps: f } : null; }
  return null;
}
// What a size search changed, in words, for the result and for a target that could not be met.
export function describeAdjust(p0, p) {
  const out = [];
  if (p.W !== p0.W || p.H !== p0.H) out.push(`${p.W}×${p.H} instead of ${p0.W}×${p0.H}`);
  if (Math.abs(p.fps - p0.fps) > 0.01) out.push(`${+p.fps.toFixed(2)} fps instead of ${+p0.fps.toFixed(2)}`);
  if (p.settings.format === 'gif' && p.colors !== p0.colors) out.push(`${p.colors} colors instead of ${p0.colors}`);
  if (p.settings.format === 'webp' && p.webpQ !== p0.webpQ) out.push(`quality ${p.webpQ} instead of ${p0.webpQ}`);
  return out;
}

// ---------- Names and times ----------
const pad = (n, l = 2) => String(n).padStart(l, '0');
export function clock(sec, { ms = true } = {}) {
  const t = Math.max(0, Math.round((sec || 0) * 1000)), h = Math.floor(t / 3600000), m = Math.floor(t / 60000) % 60, s = Math.floor(t / 1000) % 60;
  return `${h ? h + ':' + pad(m) : m}:${pad(s)}${ms ? '.' + pad(t % 1000, 3) : ''}`;
}
// "1:02:03.5", "2:03.250", "75.5" or "75" → seconds; null when it is not a time.
export function parseClock(text) {
  const parts = String(text || '').trim().replace(',', '.').split(':');
  if (!parts.length || parts.length > 3 || parts.some(p => !/^\d+(\.\d+)?$/.test(p.trim()))) return null;
  return parts.reduce((acc, p) => acc * 60 + +p, 0);
}
export function autoName(sourceName, from, to) {
  const stem = String(sourceName || 'FrameCut').replace(/\.[^.\\/]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').trim().slice(0, 80) || 'FrameCut';
  const at = Math.floor(from), h = Math.floor(at / 3600), m = Math.floor(at / 60) % 60, s = at % 60;
  return `${stem} ${h ? pad(h) + 'h' : ''}${pad(m)}m${pad(s)}s ${+(to - from).toFixed(1)}s`;
}
