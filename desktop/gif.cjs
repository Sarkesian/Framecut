// Make GIF: turns a selection of a video into an animated GIF (or animated WebP).
//
// Sources are opened in place and only probed: nothing is copied, proxied or decoded up front, so a
// multi-hour recording opens as fast as a short clip. Thumbnails and still frames are single seeked
// frames, the preview and the export seek straight to the selection, and every size that is reported
// as "actual" was read back from a file that was really encoded.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { run, ffmpeg, ffprobe, probeMedia, detectEncoders } = require('./tools.cjs');
const G = require('../shared/gif.mjs');

const MAX_ATTEMPTS = 8;             // encodes a size limit may take
const PREVIEW_FRAMES = 240, PREVIEW_LOAD = 120e6; // a preview covers the whole selection up to this much work
const WINDOW_MAX = 15 * 60;         // longest stretch transcoded for playback of a source Chromium cannot play
const f = n => String(+(+n).toFixed(4));
const mb = n => +(n / 1e6).toFixed(n < 1e7 ? 2 : 1);

// ---------- Reading back what was written ----------
// Sequential reader over a file with a 1 MB window, so a large GIF is walked without loading it.
async function reader(file) {
  const fh = await fsp.open(file, 'r'), size = (await fh.stat()).size, buf = Buffer.alloc(1 << 20);
  let start = 0, len = 0, pos = 0;
  const fill = async n => {
    if (pos >= start && pos + n <= start + len) return;
    if (pos + n > size) throw Error('The file ends unexpectedly.');
    start = pos; len = (await fh.read(buf, 0, Math.min(buf.length, size - pos), pos)).bytesRead;
    if (len < n) throw Error('The file ends unexpectedly.');
  };
  return {
    size, close: () => fh.close(), tell: () => pos, eof: () => pos >= size,
    async bytes(n) { await fill(n); const b = Buffer.from(buf.subarray(pos - start, pos - start + n)); pos += n; return b; },
    async u8() { await fill(1); return buf[pos++ - start]; },
    skip(n) { pos += n; },
  };
}
// Frame count, each frame's delay, the loop block and the palette of a GIF, from its own blocks.
async function inspectGif(file) {
  const r = await reader(file);
  try {
    const head = await r.bytes(13);
    if (!/^GIF8[79]a$/.test(head.toString('latin1', 0, 6))) throw Error('Not a GIF file.');
    const out = { format: 'gif', bytes: r.size, width: head.readUInt16LE(6), height: head.readUInt16LE(8), frames: 0, delays: [], loop: null, globalColors: 0, localPalettes: 0 };
    if (head[10] & 0x80) { const n = 2 << (head[10] & 7), t = await r.bytes(n * 3), seen = new Set(); for (let i = 0; i < n; i++) seen.add(t.readUIntBE(i * 3, 3)); out.globalColors = seen.size; }
    const skipBlocks = async () => { for (;;) { const n = await r.u8(); if (!n) return; r.skip(n); } };
    let delay = 0, done = false;
    while (!done && !r.eof()) {
      const kind = await r.u8();
      if (kind === 0x3B) done = true;
      else if (kind === 0x21) {
        const label = await r.u8();
        if (label === 0xF9) { const b = await r.bytes(6); delay = b.readUInt16LE(2); }
        else if (label === 0xFF) {
          const n = await r.u8(), id = (await r.bytes(n)).toString('latin1');
          if (id === 'NETSCAPE2.0') { const sub = await r.bytes((await r.u8())); if (sub[0] === 1) out.loop = sub.readUInt16LE(1); }
          await skipBlocks();
        } else await skipBlocks();
      } else if (kind === 0x2C) {
        const d = await r.bytes(9); if (d[8] & 0x80) { out.localPalettes++; r.skip(3 * (2 << (d[8] & 7))); }
        r.skip(1); await skipBlocks(); out.frames++; out.delays.push(delay * 10); delay = 0;
      } else throw Error('The GIF has an unknown block.');
    }
    if (!done) throw Error('The GIF has no end marker.');
    return timingOf(out);
  } finally { await r.close(); }
}
// The same for an animated WebP (RIFF container: VP8X canvas, ANIM loop count, one ANMF per frame).
async function inspectWebp(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const size = (await fh.stat()).size, at = async (pos, n) => { const b = Buffer.alloc(n); if ((await fh.read(b, 0, n, pos)).bytesRead < n) throw Error('The file ends unexpectedly.'); return b; };
    const head = await at(0, 12);
    if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WEBP') throw Error('Not a WebP file.');
    const out = { format: 'webp', bytes: size, width: 0, height: 0, frames: 0, delays: [], loop: null, animated: false };
    for (let pos = 12; pos + 8 <= size;) {
      const h = await at(pos, 8), id = h.toString('latin1', 0, 4), n = h.readUInt32LE(4);
      if (id === 'VP8X') { const b = await at(pos + 8, 10); out.animated = !!(b[0] & 2); out.width = b.readUIntLE(4, 3) + 1; out.height = b.readUIntLE(7, 3) + 1; }
      else if (id === 'ANIM') out.loop = (await at(pos + 8, 6)).readUInt16LE(4);
      else if (id === 'ANMF') { const b = await at(pos + 8, 16); out.frames++; out.delays.push(b.readUIntLE(12, 3)); }
      pos += 8 + n + (n & 1);
    }
    if (!out.frames) throw Error('The WebP has no animation frames.');
    return timingOf(out);
  } finally { await fh.close(); }
}
function timingOf(o) {
  const total = o.delays.reduce((a, b) => a + b, 0), hist = {};
  for (const d of o.delays) hist[d] = (hist[d] || 0) + 1;
  const { delays, ...rest } = o;
  return { ...rest, duration: total / 1000, fps: total > 0 ? +(o.frames * 1000 / total).toFixed(3) : 0, delayMs: Object.entries(hist).map(([ms, count]) => ({ ms: +ms, count })).sort((a, b) => b.count - a.count).slice(0, 6) };
}
const inspect = (file, format) => (format === 'webp' ? inspectWebp(file) : inspectGif(file));

// Put a file on the Windows clipboard the way Explorer does (so it can be pasted into a chat or a folder).
async function copyFileToClipboard(file) {
  if (process.platform !== 'win32') throw Error('Copying a file to the clipboard is only available on Windows.');
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', 'Set-Clipboard -LiteralPath $env:FRAMECUT_CLIP_FILE'], { env: { ...process.env, FRAMECUT_CLIP_FILE: file } });
}

class GifMaker {
  constructor({ library, jobs, studio, cacheDir, prefs, paletteBudget = 1.2e9 }) {
    this.library = library; this.jobs = jobs; this.studio = studio; this.prefs = prefs; this.paletteBudget = paletteBudget;
    this.root = path.join(cacheDir, 'gif');
    this.dirs = { frames: path.join(this.root, 'frames'), previews: path.join(this.root, 'previews'), windows: path.join(this.root, 'windows'), flat: path.join(this.root, 'projects'), work: path.join(this.root, 'work') };
    this.sources = new Map(); this.frameJobs = new Map(); this.frameQueue = []; this.frameRunning = 0;
    this.previews = new Map(); this.previewJob = null; this.windowJobs = new Map(); this.made = new Set();
  }
  // Everything here is rebuildable and belongs to one session: start clean so nothing piles up.
  async init() {
    await fsp.rm(this.root, { recursive: true, force: true }).catch(() => {});
    for (const d of Object.values(this.dirs)) await fsp.mkdir(d, { recursive: true });
  }

  // ---------- Sources ----------
  public(s) { return { id: s.id, name: s.name, path: s.path, folder: path.dirname(s.path), bytes: s.bytes, duration: s.duration, width: s.width, height: s.height, fps: s.fps, vfr: s.vfr, vcodec: s.vcodec, playable: s.playable, project: !!s.project, url: `/api/gif/source/${s.id}/video` }; }
  source(id) { const s = this.sources.get(String(id)); if (!s) throw Object.assign(Error('That video is no longer open. Choose it again.'), { code: 'closed' }); if (!fs.existsSync(s.path)) throw Error(`“${s.name}” can no longer be found. It may have been moved or deleted.`); return s; }
  async open({ path: file, mediaId, name, project = false } = {}) {
    if (mediaId) { const a = this.library.get(String(mediaId)); if (!a) throw Error('That media is no longer in your library.'); if (a.missing) throw Error(`“${a.name}” is missing. Relink it first.`); file = a.path; name ||= a.name; }
    if (!file) throw Error('Choose a video file.');
    const abs = path.resolve(String(file)), st = await fsp.stat(abs).catch(() => null);
    if (!st || !st.isFile()) throw Error('File not found: ' + path.basename(abs));
    let info;
    try { info = await probeMedia(abs); } catch (e) { throw Error(`“${path.basename(abs)}” could not be opened: ${e.message}`); }
    if (info.kind !== 'video' || !info.width || !info.height) throw Error(`“${path.basename(abs)}” has no video to make a GIF from.`);
    // A variable frame rate shows as a nominal rate that differs from the average one.
    // It is only shown as a note, so when it cannot be read it stays unknown (null) rather than failing the open.
    let vfr = null;
    try { const r = JSON.parse((await run(ffprobe, ['-v', 'quiet', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,avg_frame_rate', '-of', 'json', abs])).out).streams[0]; const q = v => { const [a, b] = String(v || '0/1').split('/').map(Number); return b ? a / b : 0; }; const a = q(r.avg_frame_rate), n = q(r.r_frame_rate); vfr = a > 0 && n > 0 ? Math.abs(a - n) / n > 0.02 : null; } catch { vfr = null; }
    const id = createHash('sha1').update(abs.toLowerCase() + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 16);
    const s = { id, path: abs, name: name || path.basename(abs), bytes: st.size, duration: info.duration, width: info.width, height: info.height, fps: info.fps || 30, vfr, vcodec: info.vcodec, acodec: info.acodec, project };
    s.playable = this.library.playable({ path: abs, video: true, kind: 'video', vcodec: info.vcodec, audio: info.audio, acodec: info.acodec });
    this.sources.set(id, s); return this.public(s);
  }
  async close(id) {
    const s = this.sources.get(String(id)); if (!s) return; this.sources.delete(s.id);
    await fsp.rm(path.join(this.dirs.frames, s.id), { recursive: true, force: true }).catch(() => {});
    for (const n of await fsp.readdir(this.dirs.windows).catch(() => [])) if (n.startsWith(s.id + '-')) await fsp.rm(path.join(this.dirs.windows, n), { force: true }).catch(() => {});
    if (s.project && s.path.startsWith(this.dirs.flat + path.sep)) await fsp.rm(s.path, { force: true }).catch(() => {});
  }
  // An edited project becomes a source by rendering it once with the editor's own export (so cuts, text,
  // effects and transitions are all in it); the GIF is then made from that file like from any other.
  flatten({ project, rasters }) {
    if ([...this.jobs.jobs.values()].some(j => j.type === 'export' && ['queued', 'running'].includes(j.status))) throw Error('An export is already running. Wait for it to finish or cancel it.');
    const output = path.join(this.dirs.flat, `${randomUUID()}.mp4`);
    return this.studio.exportVideo({ project, rasters, settings: { format: 'mp4', codec: 'h264', quality: 'high', audioBitrate: 128, subtitles: 'burn', output, overwrite: true, hardware: this.prefs().hardware === 'off' ? 'off' : 'auto' } });
  }

  // ---------- Single frames (timeline thumbnails, stills for the viewer) ----------
  // mode 'key': the nearest earlier keyframe (fast, for the filmstrip). mode 'exact': the frame at t.
  frame(id, t, { height = 54, mode = 'key', signal } = {}) {
    const s = this.source(id);
    const h = Math.min(1080, Math.max(32, Math.round(height / 2) * 2)), at = Math.max(0, Math.min(+t || 0, Math.max(0, s.duration - 0.04)));
    const file = path.join(this.dirs.frames, s.id, `${h}-${mode === 'exact' ? 'x' : 'k'}-${Math.round(at * 1000)}.jpg`);
    if (fs.existsSync(file)) return Promise.resolve(file);
    let job = this.frameJobs.get(file);
    if (!job) {
      const controller = new AbortController();
      job = { waiting: 0, controller };
      job.promise = new Promise((resolve, reject) => { this.frameQueue.push({ file, s, at, h, mode, job, resolve, reject }); this.pumpFrames(); }).finally(() => this.frameJobs.delete(file));
      job.promise.catch(() => {});
      this.frameJobs.set(file, job);
    }
    // A request that goes away (the timeline was zoomed or scrolled on) stops its FFmpeg unless someone else still wants it.
    job.waiting++;
    signal?.addEventListener('abort', () => { if (--job.waiting <= 0) job.controller.abort(); }, { once: true });
    return job.promise;
  }
  pumpFrames() {
    while (this.frameRunning < 3 && this.frameQueue.length) {
      const q = this.frameQueue.pop(); // newest first: what the user is looking at now
      if (q.job.controller.signal.aborted) { q.reject(Object.assign(Error('Cancelled'), { cancelled: true })); continue; }
      this.frameRunning++;
      (async () => {
        await fsp.mkdir(path.dirname(q.file), { recursive: true });
        const tmp = `${q.file}.${randomUUID().slice(0, 8)}.part.jpg`;
        try {
          await run(ffmpeg, ['-y', '-v', 'error', '-nostdin', ...(q.mode === 'exact' ? [] : ['-noaccurate_seek']), '-ss', f(q.at), '-i', q.s.path, '-an', '-sn', '-dn', '-frames:v', '1', '-vf', `scale=-2:${q.h}:flags=bilinear`, '-q:v', q.mode === 'exact' ? '3' : '5', '-f', 'image2', tmp], { signal: q.job.controller.signal });
          await fsp.rename(tmp, q.file); return q.file;
        } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
      })().then(q.resolve, q.reject).finally(() => { this.frameRunning--; this.pumpFrames(); });
    }
  }

  // ---------- Playback copy of a stretch of a source Chromium cannot play (WMV, AVI, ProRes…) ----------
  // Only the stretch being worked on is transcoded, never the whole file.
  window({ sourceId, from, to }) {
    const s = this.source(sourceId);
    const a = Math.max(0, Math.floor(+from || 0)), b = Math.min(s.duration, Math.max(a + 1, Math.min(a + WINDOW_MAX, Math.ceil(+to || 0))));
    const name = `${s.id}-${a}-${Math.round(b)}.mp4`, file = path.join(this.dirs.windows, name), result = { url: '/api/gif/window/' + name, from: a, to: b };
    if (fs.existsSync(file)) return { result };
    if (this.windowJobs.has(name)) return { job: this.windowJobs.get(name) };
    const job = this.jobs.add({ type: 'gif-window', label: 'Preparing playback · ' + s.name, lane: 'light', hidden: true }, async ({ signal, progress }) => {
      const tmp = file + '.part.mp4';
      try {
        await run(ffmpeg, ['-y', '-v', 'error', '-nostdin', '-ss', f(a), '-t', f(b - a), '-i', s.path, '-an', '-sn', '-dn', '-vf', "scale=-2:'min(720,ih)',format=yuv420p", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-g', '15', '-movflags', '+faststart', '-progress', 'pipe:1', tmp], { signal, onStdout: progressFrom(b - a, progress) });
        await fsp.rename(tmp, file); return result;
      } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
    });
    this.windowJobs.set(name, job.id); job.promise.catch(() => {}).finally(() => this.windowJobs.delete(name));
    return { job: job.id };
  }

  // ---------- Encoding ----------
  // NVIDIA decoding is used only where it was measured to be faster (see hardwarePath), and only when the
  // user has not turned hardware acceleration off. GIF and WebP encoding itself always runs on the CPU.
  async hwaccel(s, p) {
    if (!p.settings.hardware || this.prefs().hardware === 'off') return null;
    const want = G.hardwarePath(p, s.vcodec); if (!want) return null;
    return (await detectEncoders()).nvenc ? want : null;
  }
  // One real encode of a plan into `out`. Returns what the written file actually contains.
  async encodeOnce(s, p, out, { signal, progress = () => {}, label = 'Encoding' }) {
    const mem = G.memoryPlan(p, { budget: this.paletteBudget, limit: Math.min(6e9, os.totalmem() * 0.4) });
    if (mem.tooBig) throw Object.assign(Error(`Playing a clip backwards needs all of its frames in memory at once — about ${(mem.reverseBytes / 1e9).toFixed(1)} GB for ${p.baseFrames.toLocaleString()} frames at ${p.W}×${p.H}. Shorten the selection, lower the resolution or frame rate, or use normal direction.`), { code: 'memory' });
    const started = Date.now(), palette = `${out}.palette.png`;
    const pass = (kind, hw, lo, hi, text) => run(ffmpeg, G.encodeArgs(p, s.path, out, { pass: kind, palette, hwaccel: hw }), { signal, onStdout: kind === 'palette' ? undefined : progressFrom(p.duration, v => progress(lo + Math.min(1, v) * (hi - lo), text)) });
    const attempt = async hw => {
      if (mem.twoPass) { progress(0, `${label}: reading colors…`); await pass('palette', hw); await pass('apply', hw, 0.35, 1, `${label}…`); }
      else { progress(0, `${label}…`); await pass('single', hw, 0, 1, `${label}…`); }
    };
    let hw = await this.hwaccel(s, p), fallback = false;
    try {
      try { await attempt(hw); }
      catch (e) { if (!hw || e.cancelled) throw e; hw = null; fallback = true; await attempt(null); } // hardware decoding failed: decode in software
      const info = await inspect(out, p.settings.format);
      if (!info.frames) throw Error('The encoder produced an empty file.');
      return { ...info, twoPass: mem.twoPass, hwaccel: hw, hwFallback: fallback, ms: Date.now() - started };
    } catch (e) { await fsp.rm(out, { force: true }).catch(() => {}); throw e; }
    finally { await fsp.rm(palette, { force: true }).catch(() => {}); }
  }
  // Encode under a size limit. Every step is a real encode and the next one is chosen from its real size;
  // the result is whichever real file is the best one under the limit (or, failing that, the smallest).
  async encodeToFit(s, base, capBytes, out, { signal, progress, startAdjust = null, label = 'Encoding' }) {
    const p0 = G.plan(base), attempts = [], files = [];
    let adjust = startAdjust || {}, best = null, over = null, eased = false, floors = false;
    try {
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        const p = G.plan({ ...base, adjust }), file = `${out}.try${i}`; files.push(file);
        const text = i ? `Fitting under ${mb(capBytes)} MB · attempt ${i + 1}: ${p.W}×${p.H}, ${+p.fps.toFixed(1)} fps${p.settings.format === 'gif' ? `, ${p.colors} colors` : `, quality ${p.webpQ}`}` : label;
        const info = await this.encodeOnce(s, p, file, { signal, progress, label: text });
        attempts.push({ width: p.W, height: p.H, fps: p.fps, colors: p.settings.format === 'gif' ? p.colors : null, quality: p.webpQ, bytes: info.bytes, fits: info.bytes <= capBytes });
        const entry = { file, p, info, adjust };
        if (info.bytes <= capBytes) {
          if (!best || info.bytes > best.info.bytes) best = entry;
          // Well under the limit after giving something up: take part of it back, once.
          const up = !eased && i > 0 && i < MAX_ATTEMPTS - 1 ? G.easeBack(p0, adjust, info.bytes, capBytes) : null;
          if (!up) break; eased = true; adjust = up;
        } else {
          if (!over || info.bytes < over.info.bytes) over = entry;
          if (best) break; // easing back went over: keep the one that fit
          const next = G.nextSizeStep(p0, { adjust, bytes: info.bytes }, capBytes);
          if (!next) { floors = true; break; } adjust = next;
        }
      }
      const final = best || over;
      await fsp.rename(final.file, out);
      return { p: final.p, p0, info: final.info, attempts, met: !!best, floors, changes: G.describeAdjust(p0, final.p), adjust: final.adjust };
    } finally { for (const file of files) await fsp.rm(file, { force: true }).catch(() => {}); }
  }
  request({ sourceId, from, to, crop, settings }) {
    const s = this.source(sourceId), st = G.normalizeSettings(settings);
    const a = Math.max(0, Math.min(+from || 0, s.duration)), b = Math.max(0, Math.min(Number.isFinite(+to) ? +to : s.duration, s.duration));
    if (!(b - a >= 0.02)) throw Error('Select a part of the video first: the end has to come after the start.');
    return { s, base: { src: { width: s.width, height: s.height, fps: s.fps }, from: a, to: b, crop: crop || null, settings: st } };
  }
  static key(s, base) { return createHash('sha1').update(JSON.stringify([s.id, f(base.from), f(base.to), G.cleanCrop(base.crop, base.src), base.settings])).digest('hex').slice(0, 20); }

  // ---------- Preview ----------
  // The preview is a real encode with the export's own arguments. It covers the whole selection when that
  // is quick; otherwise the first part of it, and the size of the full GIF is then an estimate.
  preview(body) {
    const { s, base } = this.request(body), key = GifMaker.key(s, base);
    const known = this.previews.get(key); if (known && fs.existsSync(known.file)) return { result: known.result };
    if (this.previewJob) this.jobs.cancel(this.previewJob); // only the newest settings matter
    const job = this.jobs.add({ type: 'gif-preview', label: 'GIF preview · ' + s.name, lane: 'gifpreview', hidden: true }, async ({ signal, progress }) => {
      const full = G.plan(base), ext = base.settings.format;
      const fit = Math.max(10, Math.min(PREVIEW_FRAMES, Math.floor(PREVIEW_LOAD / (full.W * full.H))));
      const partial = full.baseFrames > fit, sampleLen = partial ? fit / full.fps * base.settings.speed : full.len;
      const sample = partial ? { ...base, to: base.from + sampleLen } : base;
      const file = path.join(this.dirs.previews, `${key}.${ext}`), cap = base.settings.target ? base.settings.targetMB * 1e6 : 0;
      let p, info, fitResult = null;
      if (cap) {
        // A sample is held to its share of the limit, so the preview shows the picture the limit will leave.
        const share = partial ? cap * G.plan(sample).frames / full.frames : cap;
        fitResult = await this.encodeToFit(s, sample, share, file, { signal, progress, label: 'Rendering preview' }); ({ p, info } = fitResult);
      } else { p = G.plan(sample); info = await this.encodeOnce(s, p, file, { signal, progress, label: 'Rendering preview' }); }
      const scaleUp = partial ? full.frames / p.frames : 1;
      const result = {
        key, url: `/api/gif/preview/${key}.${ext}?t=${Date.now()}`, format: ext, partial, sampleLen, actual: !partial,
        bytes: info.bytes, estimateBytes: Math.round(info.bytes * scaleUp), width: info.width, height: info.height, frames: info.frames, duration: info.duration, fps: info.fps, delayMs: info.delayMs, loop: info.loop,
        fullFrames: Math.round(p.frames * scaleUp), fullDuration: partial ? full.duration : info.duration, mode: p.mode, dither: p.dither, colors: p.colors, quality: p.webpQ, twoPass: info.twoPass, hwaccel: info.hwaccel, ms: info.ms,
        target: fitResult ? { mb: base.settings.targetMB, met: fitResult.met, floors: fitResult.floors, changes: fitResult.changes, attempts: fitResult.attempts, adjust: fitResult.adjust } : null,
      };
      this.previews.set(key, { file, result, at: Date.now() });
      // Keep the few newest previews; older files go.
      for (const [k, v] of [...this.previews].sort((x, y) => y[1].at - x[1].at).slice(6)) { this.previews.delete(k); await fsp.rm(v.file, { force: true }).catch(() => {}); }
      return result;
    });
    this.previewJob = job.id; job.promise.catch(() => {}).finally(() => { if (this.previewJob === job.id) this.previewJob = null; });
    return { job: job.id };
  }

  // ---------- Export ----------
  defaultFolder() { return this.prefs().gif?.outputDir || this.prefs().exportFolder || path.join(os.homedir(), 'Videos', 'FrameCut'); }
  defaultPath({ name, ext, folder }) {
    const base = folder ? path.resolve(String(folder)) : this.defaultFolder(), e = ext === 'webp' ? 'webp' : 'gif';
    const clean = String(name || 'FrameCut GIF').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').trim().slice(0, 120) || 'FrameCut GIF';
    let file = path.join(base, `${clean}.${e}`), i = 2; while (fs.existsSync(file)) file = path.join(base, `${clean} (${i++}).${e}`);
    return { path: file, folder: base };
  }
  export(body) {
    const { s, base } = this.request(body), ext = base.settings.format;
    const output = body.output ? path.resolve(String(body.output)) : ''; if (!output) throw Error('Choose where to save the GIF.');
    if (path.extname(output).toLowerCase() !== '.' + ext) throw Error(`The file name has to end in .${ext}.`);
    if (!path.basename(output, path.extname(output)).trim()) throw Error('Type a name for the file.');
    const same = p => !!p && path.resolve(p).toLowerCase() === output.toLowerCase();
    if (same(s.path)) throw Object.assign(Error('That is the video you are making the GIF from. Choose a different file name.'), { code: 'source' });
    const used = [...this.library.assets.values()].find(a => same(a.path) || same(a.proxy));
    if (used) throw Object.assign(Error(`“${path.basename(output)}” is a media file in your library (${used.name}). Choose a different file name.`), { code: 'source' });
    if (!body.overwrite && fs.existsSync(output)) throw Object.assign(Error(`“${path.basename(output)}” already exists in that folder.`), { code: 'exists' });
    // The folder has to exist (or be creatable) and be writable before any encoding starts.
    const dir = path.dirname(output), part = path.join(dir, `.${path.basename(output)}.framecut-part`);
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(part, ''); fs.rmSync(part, { force: true }); }
    catch (e) { throw Object.assign(Error(`FrameCut can’t save to ${dir} (${e.code === 'ENOENT' ? 'the folder or drive does not exist' : e.code === 'EACCES' || e.code === 'EPERM' ? 'no permission to write there' : e.code || e.message}). Choose another folder.`), { code: 'folder' }); }
    const key = GifMaker.key(s, base), cap = base.settings.target ? base.settings.targetMB * 1e6 : 0;
    return this.jobs.add({ type: 'gif', label: `Creating ${ext === 'webp' ? 'WebP' : 'GIF'} · ${s.name}`, lane: 'gif', meta: { output } }, async ({ signal, progress }) => {
      const started = Date.now();
      try {
        let info, p, fit = null, reused = false;
        const ready = this.previews.get(key);
        if (ready?.result.actual && fs.existsSync(ready.file)) {
          // The preview already is this exact GIF (same selection, same settings, whole length): use it.
          progress(0.5, 'Saving…'); await fsp.copyFile(ready.file, part); info = await inspect(part, ext); reused = true;
          p = G.plan({ ...base, adjust: ready.result.target?.adjust || {} });
          if (ready.result.target) fit = { met: ready.result.target.met, floors: ready.result.target.floors, changes: ready.result.target.changes, attempts: ready.result.target.attempts };
        } else if (cap) {
          // A preview of a sample already found roughly what the limit needs; start there.
          const hint = this.previews.get(key)?.result.target?.adjust || null;
          fit = await this.encodeToFit(s, base, cap, part, { signal, progress, startAdjust: hint, label: 'Encoding' }); ({ p, info } = fit);
        } else { p = G.plan(base); info = await this.encodeOnce(s, p, part, { signal, progress, label: 'Encoding' }); }
        progress(0.995, 'Saving…');
        await fsp.rename(part, output); // replaces an existing file in one step (the user agreed to that)
        this.made.add(output.toLowerCase());
        const bytes = (await fsp.stat(output)).size;
        return {
          output, format: ext, bytes, width: info.width, height: info.height, frames: info.frames, duration: info.duration, fps: info.fps, delayMs: info.delayMs, loop: info.loop, plays: Number.isFinite(G.plays(base.settings)) ? G.plays(base.settings) : null,
          colors: ext === 'gif' ? p.colors : null, quality: p.webpQ, mode: p.mode, dither: ext === 'gif' ? p.dither : null, twoPass: !!info.twoPass, hwaccel: info.hwaccel || null, hwFallback: !!info.hwFallback, reused, elapsedMs: Date.now() - started,
          target: cap ? { mb: base.settings.targetMB, met: bytes <= cap, floors: !!fit?.floors, changes: fit?.changes || [], attempts: fit?.attempts || [] } : null,
        };
      } catch (e) { await fsp.rm(part, { force: true }).catch(() => {}); throw e; }
    });
  }
  // Only files this session made can be put on the clipboard through the service.
  async copy(file) {
    const abs = path.resolve(String(file || ''));
    if (!this.made.has(abs.toLowerCase()) || !fs.existsSync(abs)) throw Error('That file is not available to copy any more.');
    await copyFileToClipboard(abs); return { ok: true };
  }
}
function progressFrom(dur, progress) { return d => { const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].at(-1); if (m && dur > 0) progress(Math.min(1, +m[1] / 1e6 / dur)); }; }

module.exports = { GifMaker, inspectGif, inspectWebp, inspect, copyFileToClipboard };
