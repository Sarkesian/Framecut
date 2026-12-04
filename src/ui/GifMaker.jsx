// Make GIF: choose a video, mark the part you want (and optionally a region of the picture), create the GIF.
// Viewer with crop on the left, timeline beneath it, settings and output on the right.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { ArrowLeft, Upload, Film, Clapperboard, ClipboardPaste, Play, Pause, ChevronLeft, ChevronRight, Repeat, Crop, ZoomIn, ZoomOut, Maximize2, ScanLine, LoaderCircle, RotateCcw, Keyboard, SkipBack, SkipForward, TriangleAlert, Eye } from 'lucide-preact';
import { api, native, waitJob } from '../lib/api.js';
import { media, toast } from '../lib/state.js';
import { beginDrag } from '../lib/drag.js';
import { shortTime, bytes } from '../lib/format.js';
import { Logo } from './Logo.jsx';
import { Segmented, Progress, Empty, showDialog, Modal, Kbd } from './kit.jsx';
import * as S from '../lib/gif.js';
import * as G from '../../shared/gif.mjs';
import { GifPanel } from './GifPanel.jsx';

// ---------- Viewer state (playhead, playback) ----------
export const time = signal(0), playing = signal(false), looping = signal(true), cropTool = signal(false), cropOnly = signal(false);
export const viewMode = signal('source'); // source | gif | both
const viewer = { video: null, offset: 0, usable: () => false };
export function seek(t) {
  const s = S.source.value; if (!s) return;
  const v = Math.max(0, Math.min(t, s.duration)); time.value = v;
  if (viewer.video && viewer.usable(v)) { try { viewer.video.currentTime = Math.max(0, v - viewer.offset); } catch {} }
}
export function togglePlay() {
  const s = S.source.value, v = viewer.video; if (!s) return;
  if (playing.value) { v?.pause(); playing.value = false; return; }
  const { from, to } = S.sel.value;
  if (time.value < from - 1e-3 || time.value >= to - 1 / s.fps) seek(from);
  if (!v || !viewer.usable(time.value)) return toast('Playback of this part is still being prepared. It starts as soon as it is ready.');
  v.playbackRate = Math.max(0.25, Math.min(4, S.settings.value.speed));
  v.play().then(() => { playing.value = true; }, e => toast('This video could not be played: ' + e.message, 'error'));
}
export const step = n => { const s = S.source.value; if (!s) return; if (playing.value) togglePlay(); seek(S.snap(time.value + n / s.fps)); };

// ---------- The source picture: the video itself, or a playback copy of the stretch in use ----------
function SourcePane({ cropView, showCropTool }) {
  const s = S.source.value, c = G.cleanCrop(S.crop.value, s);
  const stage = useRef(), video = useRef();
  const [box, setBox] = useState({ w: 0, h: 0 }), [failed, setFailed] = useState(false), [win, setWin] = useState(null), [still, setStill] = useState(null);
  const direct = s.playable && !failed;
  useLayoutEffect(() => { const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height })); ro.observe(stage.current); return () => ro.disconnect(); }, []);
  useEffect(() => { setFailed(false); setWin(null); }, [s.id]);
  const usable = t => (direct ? true : !!win?.url && t >= win.from - 0.01 && t <= win.to + 0.01);
  useEffect(() => {
    viewer.video = video.current; viewer.offset = direct ? 0 : win?.from || 0; viewer.usable = usable;
    return () => { if (viewer.video === video.current) { viewer.video = null; viewer.usable = () => false; } };
  });
  // A source Chromium cannot play gets a playback copy of the selected stretch only (with a little room around it).
  const { from, to } = S.sel.value;
  useEffect(() => {
    if (direct) return; if (win?.url && from >= win.from && to <= win.to) return;
    let stop = false; const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        setWin(w => ({ ...(w || {}), pending: true, p: 0 }));
        const r = await api('/api/gif/window', { sourceId: s.id, from: Math.max(0, from - 2), to: to + 2 });
        const res = r.result || await waitJob(r.job, p => { if (!stop) setWin(w => ({ ...(w || {}), pending: true, p })); }, ctl.signal);
        if (!stop) setWin({ ...res, pending: false });
      } catch (e) { if (!stop && !e.cancelled) { setWin(w => ({ ...(w || {}), pending: false })); toast('Playback could not be prepared: ' + e.message, 'error'); } }
    }, 500);
    return () => { stop = true; clearTimeout(t); ctl.abort(); };
  }, [direct, s.id, from, to, win?.url]);
  // Outside the playback copy the viewer shows the exact frame as a still.
  const t = time.value, needStill = !direct && !usable(t);
  useEffect(() => { if (!needStill) return setStill(null); const id = setTimeout(() => setStill(`/api/gif/source/${s.id}/frame?t=${t.toFixed(3)}&h=720&mode=exact`), 140); return () => clearTimeout(id); }, [needStill, t, s.id]);
  // Follow the video while it plays; stop or loop at the end of the selection.
  useEffect(() => {
    if (!playing.value) return; let raf; const v = video.current; if (!v) return;
    // Returns false once playback has stopped at the end of the selection.
    const check = () => {
      if (!playing.peek()) return false; // paused since this was queued
      const now = v.currentTime + viewer.offset, { from: a, to: b } = S.sel.peek();
      if (now >= b - 0.5 / s.fps || v.ended) { if (looping.peek()) { v.currentTime = Math.max(0, a - viewer.offset); time.value = a; if (v.paused) v.play().catch(() => { playing.value = false; }); } else { v.pause(); playing.value = false; time.value = b; return false; } }
      else time.value = now;
      return true;
    };
    const tick = () => { if (check()) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    // Animation frames stop while the window is hidden or minimised; the video's own clock keeps the loop honest then.
    v.addEventListener('timeupdate', check); v.addEventListener('ended', check);
    return () => { cancelAnimationFrame(raf); v.removeEventListener('timeupdate', check); v.removeEventListener('ended', check); };
  }, [playing.value, s.id, win?.url, direct]);
  useEffect(() => { if (video.current) video.current.playbackRate = Math.max(0.25, Math.min(4, S.settings.value.speed)); }, [S.settings.value.speed, win?.url]);
  useEffect(() => () => { playing.value = false; }, []);

  // Fit the picture (whole frame, or just the cropped region) into the stage.
  const shown = cropView ? { w: c.w, h: c.h } : { w: s.width, h: s.height };
  const k = Math.min((box.w - 24) / shown.w, (box.h - 24) / shown.h), W = Math.max(40, shown.w * k), H = Math.max(40, shown.h * k);
  const inner = cropView ? { width: s.width * k, height: s.height * k, left: -c.x * k, top: -c.y * k } : { width: W, height: H, left: 0, top: 0 };
  const src = direct ? s.url : win?.url || null;
  return <div class="gm-stage" ref={stage}>
    <div class="gm-frame" style={{ width: W, height: H }} onDblClick={() => showCropTool && (cropTool.value = !cropTool.value)}>
      <div class="gm-clip"><div class="gm-picture" style={inner}>
        {src && <video ref={video} key={src} src={src} muted playsInline preload="auto" style={{ visibility: needStill ? 'hidden' : 'visible' }}
          onLoadedMetadata={() => seek(time.peek())} onError={() => { if (direct) setFailed(true); }} onPause={() => { if (playing.peek() && !video.current?.seeking) playing.value = false; }} />}
        {needStill && still && <img class="gm-still" src={still} alt="" draggable={false} />}
      </div></div>
      {showCropTool && !cropView && cropTool.value && <CropBox k={k} />}
      {!direct && win?.pending && <div class="gm-prep"><LoaderCircle size={14} class="spin" />Preparing playback of this part… {Math.round((win.p || 0) * 100)}%</div>}
    </div>
  </div>;
}

// ---------- Crop rectangle: drag to move, pull an edge or corner to resize ----------
function CropBox({ k }) {
  const s = S.source.value, c = G.cleanCrop(S.crop.value, s);
  const drag = (e, hx, hy) => {
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
    const c0 = { ...c }, ratio = S.lockedRatio(), MIN = 16;
    beginDrag(e, {
      cursor: getComputedStyle(e.currentTarget).cursor,
      move: (_ev, { dx, dy }) => {
        const mx = dx / k, my = dy / k; let { x, y, w, h } = c0;
        if (!hx && !hy) return S.setCrop({ x: Math.max(0, Math.min(s.width - w, x + mx)), y: Math.max(0, Math.min(s.height - h, y + my)), w, h });
        if (hx < 0) { const nx = Math.max(0, Math.min(x + w - MIN, x + mx)); w += x - nx; x = nx; } else if (hx > 0) w = Math.max(MIN, Math.min(s.width - x, w + mx));
        if (hy < 0) { const ny = Math.max(0, Math.min(y + h - MIN, y + my)); h += y - ny; y = ny; } else if (hy > 0) h = Math.max(MIN, Math.min(s.height - y, h + my));
        if (ratio) {
          // The pulled side leads; the other follows the locked shape and stays inside the frame.
          if (hx && !hy) { h = w / ratio; y = c0.y + (c0.h - h) / 2; }
          else if (hy && !hx) { w = h * ratio; x = c0.x + (c0.w - w) / 2; }
          else { if (w / h > ratio) w = h * ratio; else h = w / ratio; if (hx < 0) x = c0.x + c0.w - w; if (hy < 0) y = c0.y + c0.h - h; }
          const fit = Math.min(1, s.width / w, s.height / h); w *= fit; h *= fit;
          x = Math.max(0, Math.min(s.width - w, x)); y = Math.max(0, Math.min(s.height - h, y));
        }
        S.setCrop({ x, y, w, h });
      },
    });
  };
  const handles = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  return <div class="gm-crop" aria-label="Crop area">
    <div class="gm-crop-rect" style={{ left: c.x * k, top: c.y * k, width: c.w * k, height: c.h * k }} onPointerDown={e => drag(e, 0, 0)}>
      <span class="gm-crop-size mono">{c.w} × {c.h}</span>
      {handles.map(([hx, hy]) => <i key={hx + ',' + hy} class={`gm-h h${hx}${hy}`} style={{ left: `${(hx + 1) * 50}%`, top: `${(hy + 1) * 50}%`, cursor: hx && hy ? (hx === hy ? 'nwse-resize' : 'nesw-resize') : hx ? 'ew-resize' : 'ns-resize' }} onPointerDown={e => drag(e, hx, hy)} />)}
    </div>
  </div>;
}

// ---------- The encoded preview, played frame by frame with the delays the file really has ----------
export const playerInfo = signal(null); // { frames, repetitions } of the preview on screen (also read by the UI tests)
function GifPlayer({ result }) {
  const canvas = useRef(), [state, setState] = useState({ ready: false, i: 0, n: result.frames, paused: false, ended: false, error: null, fallback: false });
  const ctl = useRef({});
  useEffect(() => {
    let stop = false, timer, dec; const c = ctl.current; c.paused = false;
    setState(x => ({ ...x, ready: false, i: 0, ended: false, error: null, fallback: false }));
    (async () => {
      if (!('ImageDecoder' in window)) return setState(x => ({ ...x, fallback: true }));
      try {
        const res = await fetch(result.url); if (!res.ok) throw Error('The preview file is gone. Generate it again.');
        dec = new ImageDecoder({ data: res.body, type: 'image/' + result.format }); await dec.tracks.ready; await dec.completed;
        const track = dec.tracks.selectedTrack, n = track.frameCount, plays = Number.isFinite(track.repetitionCount) ? track.repetitionCount + 1 : Infinity;
        playerInfo.value = { frames: n, repetitions: track.repetitionCount, url: result.url };
        const cv = canvas.current; cv.width = result.width; cv.height = result.height; const ctx = cv.getContext('2d');
        let i = 0, played = 0;
        const show = async () => {
          if (stop) return;
          // A decode still running when the preview is replaced is rejected by close(); that is not an error.
          const { image } = await dec.decode({ frameIndex: i }).catch(e => { if (!stop) setState(x => ({ ...x, error: 'The preview could not be shown: ' + e.message })); return {}; });
          if (!image) return; if (stop) return image.close();
          ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(image, 0, 0); const wait = Math.max(10, (image.duration || 100000) / 1000); image.close();
          setState(x => ({ ...x, ready: true, i, n }));
          c.next = () => { i++; if (i >= n) { i = 0; played++; if (played >= plays) { c.ended = true; return setState(x => ({ ...x, ended: true })); } } show(); };
          if (!c.paused) timer = setTimeout(c.next, wait);
        };
        c.replay = () => { clearTimeout(timer); i = 0; played = 0; c.ended = false; c.paused = false; setState(x => ({ ...x, ended: false, paused: false })); show(); };
        c.toggle = () => { c.paused = !c.paused; setState(x => ({ ...x, paused: c.paused })); clearTimeout(timer); if (!c.paused) c.next?.(); };
        show();
      } catch (e) { if (!stop) setState(x => ({ ...x, error: e.message })); }
    })();
    return () => { stop = true; clearTimeout(timer); try { dec?.close(); } catch {} };
  }, [result.url]);
  if (state.fallback) return <div class="gm-gif"><img src={result.url} alt="GIF preview" /></div>;
  return <div class="gm-gif">
    {state.error ? <div class="notice error"><TriangleAlert size={16} /><div>{state.error}</div></div> : <canvas ref={canvas} class="gm-gif-canvas" aria-label="GIF preview" />}
    <div class="gm-gif-bar">
      <button class="icon-btn sm" aria-label={state.ended ? 'Play again' : state.paused ? 'Play preview' : 'Pause preview'} data-tip={state.ended ? 'Play again' : state.paused ? 'Play' : 'Pause'} onClick={() => (state.ended ? ctl.current.replay?.() : ctl.current.toggle?.())}>{state.ended ? <RotateCcw size={14} /> : state.paused ? <Play size={14} /> : <Pause size={14} />}</button>
      <span class="mono muted">frame {Math.min(state.i + 1, state.n)} / {state.n}</span>
      {state.ended && <span class="muted">Stopped after {result.loop === null && result.format === 'gif' ? 'one play' : 'its last play'}, as the file says</span>}
    </div>
  </div>;
}
function PreviewPane() {
  const p = S.preview.value, fresh = S.previewFresh.value;
  if (p.status === 'running' && !p.result) return <div class="gm-stage"><div class="gm-wait"><LoaderCircle size={20} class="spin" /><b>{p.msg}</b><div style={{ width: 220 }}><Progress value={p.p} indeterminate={!(p.p > 0.01)} /></div></div></div>;
  if (p.status === 'error') return <div class="gm-stage"><div class="notice error" style={{ maxWidth: 420 }}><TriangleAlert size={16} /><div><b>The preview could not be made.</b><div style={{ whiteSpace: 'pre-line' }}>{p.error}</div><button class="btn sm" style={{ marginTop: 8 }} onClick={S.makePreview}>Try again</button></div></div></div>;
  if (!p.result) return <div class="gm-stage"><Empty icon={Eye} title="No preview yet" text="A preview is the real GIF, encoded with the settings on the right."><button class="btn primary" style={{ marginTop: 10 }} onClick={S.makePreview}>Generate preview</button></Empty></div>;
  const r = p.result;
  return <div class="gm-stage col">
    <GifPlayer result={r} />
    <div class="gm-preview-note">
      {p.status === 'running' ? <span class="row"><LoaderCircle size={13} class="spin" />Updating… {Math.round((p.p || 0) * 100)}%</span>
        : !fresh ? <span class="row warnc"><TriangleAlert size={13} />Settings changed since this preview<button class="btn sm" onClick={S.makePreview}>Update</button></span>
        : r.partial ? <span>Shows the first {shortTime(r.sampleLen)} of your selection</span> : <span>This is the whole GIF, exactly as it will be saved</span>}
    </div>
  </div>;
}

// ---------- Timeline: thumbnails, selection markers, playhead, zoom ----------
const view = signal({ a: 0, b: 1 }); // visible stretch of the source, in seconds
function zoomAt(factor, center) {
  const s = S.source.value, v = view.value, span = Math.max(Math.min(s.duration, 2 / s.fps * 8), Math.min(s.duration, (v.b - v.a) * factor));
  const c = center ?? (v.a + v.b) / 2, r = (c - v.a) / (v.b - v.a || 1); let a = c - span * r; a = Math.max(0, Math.min(s.duration - span, a));
  view.value = { a, b: a + span };
}
export const zoomFit = () => { const s = S.source.value; if (s) view.value = { a: 0, b: s.duration }; };
export function zoomToSelection() { const s = S.source.value; if (!s) return; const { from, to } = S.sel.value, pad = Math.max((to - from) * 0.5, 1); const a = Math.max(0, from - pad), b = Math.min(s.duration, to + pad); view.value = { a, b: Math.max(b, a + 0.2) }; }
// A typed time can put the selection outside what the timeline shows; bring it into view.
function reveal() { const { from, to } = S.sel.value, v = view.value; if (from < v.a || to > v.b) zoomToSelection(); }
function Timeline() {
  const s = S.source.value, v = view.value, { from, to } = S.sel.value;
  const ref = useRef(), [w, setW] = useState(0);
  useLayoutEffect(() => { const ro = new ResizeObserver(([e]) => setW(e.contentRect.width)); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  // A gutter at each end keeps the start and end handles reachable when the selection touches an end of the video.
  const PAD = 14, span = v.b - v.a, px = Math.max(1e-6, (w - 2 * PAD) / span), x = t => PAD + (t - v.a) * px, at = cx => v.a + (cx - ref.current.getBoundingClientRect().left - PAD) / px;
  // Thumbnails sit on a power-of-two time grid, so zooming and scrolling reuse frames already fetched.
  const tileH = 54, tileW = tileH * s.width / s.height, raw = span / Math.max(1, w / tileW), stepT = 2 ** Math.ceil(Math.log2(Math.max(raw, 1 / s.fps)));
  const tiles = []; if (w > 0) for (let t = Math.floor(v.a / stepT) * stepT; t < v.b && tiles.length < 80; t += stepT) tiles.push(t);
  const tick = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600].find(n => n * px >= 90) || 7200;
  const ticks = []; if (w > 0) for (let t = Math.ceil(v.a / tick) * tick; t <= v.b; t += tick) ticks.push(t);
  const scrub = e => { if (e.button !== 0) return; if (playing.value) togglePlay(); seek(S.snap(at(e.clientX))); beginDrag(e, { move: ev => seek(S.snap(at(ev.clientX))) }); };
  const dragEdge = (e, which) => { if (e.button !== 0) return; e.stopPropagation(); if (playing.value) togglePlay(); beginDrag(e, { cursor: 'ew-resize', move: ev => { const t = S.snap(at(ev.clientX)); S.setSel({ [which]: t }); seek(which === 'to' ? Math.max(0, S.sel.peek().to - 1 / s.fps) : S.sel.peek().from); } }); };
  const dragRange = e => { if (e.button !== 0) return; e.stopPropagation(); const a0 = from, len = to - from, t0 = at(e.clientX); beginDrag(e, { cursor: 'grabbing', threshold: 3, move: ev => { const a = Math.max(0, Math.min(s.duration - len, S.snap(a0 + at(ev.clientX) - t0))); S.sel.value = { from: a, to: a + len }; seek(a); }, end: (ev, info) => { if (!info.moved) seek(S.snap(at(ev.clientX))); } }); };
  const wheel = e => { e.preventDefault(); if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { const d = (e.deltaX || e.deltaY) / px; const a = Math.max(0, Math.min(s.duration - span, v.a + d)); view.value = { a, b: a + span }; } else zoomAt(e.deltaY > 0 ? 1.25 : 0.8, at(e.clientX)); };
  useEffect(() => { const el = ref.current; el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel); });
  // Overview strip: the whole video, with the visible part as a draggable window.
  const ov = useRef();
  const pan = e => { if (e.button !== 0) return; const r = ov.current.getBoundingClientRect(), go = cx => { const c = (cx - r.left) / r.width * s.duration, a = Math.max(0, Math.min(s.duration - span, c - span / 2)); view.value = { a, b: a + span }; }; go(e.clientX); beginDrag(e, { cursor: 'grabbing', move: ev => go(ev.clientX) }); };
  const pct = t => `${t / s.duration * 100}%`;
  return <div class="gm-timeline">
    <div class="gm-track" ref={ref} onPointerDown={scrub}>
      <div class="gm-ruler">{ticks.map(t => <span key={t} style={{ left: x(t) }}>{G.clock(t, { ms: tick < 1 })}</span>)}</div>
      <div class="gm-thumbs">{tiles.map(t => <img key={stepT + ':' + t} loading="lazy" draggable={false} alt="" style={{ left: x(t), width: stepT * px + 1 }} src={`/api/gif/source/${s.id}/frame?t=${Math.min(s.duration, t + stepT / 2).toFixed(3)}&h=${tileH}`} onError={e => { e.currentTarget.style.visibility = 'hidden'; }} />)}</div>
      <div class="gm-dim" style={{ left: 0, width: Math.max(0, x(from)) }} /><div class="gm-dim" style={{ left: Math.min(w, x(to)), right: 0 }} />
      <div class="gm-sel" style={{ left: x(from), width: Math.max(2, x(to) - x(from)) }} onPointerDown={dragRange}>
        <i class="gm-edge in" role="slider" aria-label="Start of selection" aria-valuenow={from} data-tip="Drag to set the start" onPointerDown={e => dragEdge(e, 'from')} />
        <i class="gm-edge out" role="slider" aria-label="End of selection" aria-valuenow={to} data-tip="Drag to set the end" onPointerDown={e => dragEdge(e, 'to')} />
      </div>
      {time.value >= v.a && time.value <= v.b && <div class="gm-playhead" style={{ left: x(time.value) }} />}
    </div>
    <div class="gm-overview" ref={ov} onPointerDown={pan} aria-label="Whole video" data-tip="The whole video. Drag to move the view">
      <i class="gm-ov-sel" style={{ left: pct(from), width: `max(2px, ${(to - from) / s.duration * 100}%)` }} />
      <i class="gm-ov-view" style={{ left: pct(v.a), width: pct(span) }} />
      <i class="gm-ov-head" style={{ left: pct(time.value) }} />
    </div>
  </div>;
}

// A time you can type: 1:02:03.5, 2:03.250 or plain seconds.
function TimeField({ label, value, onCommit, tip }) {
  const [text, setText] = useState(null), [bad, setBad] = useState(false);
  const commit = () => { if (text === null) return; const t = G.parseClock(text); if (t === null) { setBad(true); return; } setBad(false); setText(null); onCommit(t); };
  return <label class={`gm-time ${bad ? 'bad' : ''}`} data-tip={bad ? 'Type a time like 1:23.5 or 83.5' : tip}><span>{label}</span>
    <input class="input mono" aria-label={label} aria-invalid={bad} spellcheck={false} value={text ?? G.clock(value)} onFocus={e => { const el = e.target; setText(G.clock(value)); setTimeout(() => { if (document.activeElement === el) el.select(); }); }} /* select() takes the focus, so only while it still has it */ onInput={e => { setText(e.target.value); setBad(false); }} onBlur={() => { commit(); setText(null); setBad(false); }}
      onKeyDown={e => { if (e.key === 'Enter') { commit(); if (G.parseClock(text) !== null) e.target.blur(); } if (e.key === 'Escape') { e.stopPropagation(); setText(null); setBad(false); setTimeout(() => e.target.blur()); } }} /></label>;
}
function Transport() {
  const s = S.source.value, { from, to } = S.sel.value, t = time.value;
  return <div class="gm-transport">
    <div class="row gm-times">
      <TimeField label="Start" value={from} tip="Start of the GIF" onCommit={v => { S.setSel({ from: v }); seek(S.sel.peek().from); reveal(); }} />
      <button class="btn sm" data-tip="Start here" data-kbd="I" onClick={() => S.setSel({ from: t })}>Set start</button>
      <TimeField label="End" value={to} tip="End of the GIF" onCommit={v => { S.setSel({ to: v }); reveal(); }} />
      <button class="btn sm" data-tip="End here" data-kbd="O" onClick={() => S.setSel({ to: t })}>Set end</button>
      <span class="gm-len" data-tip="Length of the selection"><b class="mono">{G.clock(to - from)}</b><small>{Math.round((to - from) * s.fps)} frames</small></span>
    </div>
    <div class="row gm-play">
      <button class="icon-btn" aria-label="Go to start of selection" data-tip="Go to start" data-kbd="Home" onClick={() => seek(from)}><SkipBack size={16} /></button>
      <button class="icon-btn" aria-label="Previous frame" data-tip="Previous frame" data-kbd="←" onClick={() => step(-1)}><ChevronLeft size={17} /></button>
      <button class="icon-btn gm-playbtn" aria-label={playing.value ? 'Pause' : 'Play selection'} data-tip={playing.value ? 'Pause' : 'Play the selection'} data-kbd="Space" onClick={togglePlay}>{playing.value ? <Pause size={18} /> : <Play size={18} />}</button>
      <button class="icon-btn" aria-label="Next frame" data-tip="Next frame" data-kbd="→" onClick={() => step(1)}><ChevronRight size={17} /></button>
      <button class="icon-btn" aria-label="Go to end of selection" data-tip="Go to end" data-kbd="End" onClick={() => seek(Math.max(from, to - 1 / s.fps))}><SkipForward size={16} /></button>
      <button class={`icon-btn ${looping.value ? 'on' : ''}`} aria-label="Loop the selection" aria-pressed={looping.value} data-tip="Loop the selection" data-kbd="L" onClick={() => (looping.value = !looping.value)}><Repeat size={16} /></button>
      <span class="mono gm-now" data-tip="Playhead">{G.clock(t)}</span>
    </div>
    <div class="row gm-zoom">
      <button class="icon-btn" aria-label="Zoom out" data-tip="Zoom out" data-kbd="−" onClick={() => zoomAt(1.6, time.value)}><ZoomOut size={16} /></button>
      <button class="icon-btn" aria-label="Zoom in" data-tip="Zoom in" data-kbd="+" onClick={() => zoomAt(0.625, time.value)}><ZoomIn size={16} /></button>
      <button class="icon-btn" aria-label="Zoom to selection" data-tip="Zoom to the selection" data-kbd="Z" onClick={zoomToSelection}><ScanLine size={16} /></button>
      <button class="icon-btn" aria-label="Show whole video" data-tip="Show the whole video" data-kbd="0" onClick={zoomFit}><Maximize2 size={15} /></button>
    </div>
  </div>;
}

// ---------- Choosing a video ----------
function Picker() {
  const [projects, setProjects] = useState(null);
  useEffect(() => { api('/api/projects').then(setProjects).catch(() => setProjects([])); }, []);
  const videos = [...media.value.values()].filter(a => a.kind === 'video' && !a.missing).sort((a, b) => String(b.imported).localeCompare(String(a.imported))).slice(0, 24);
  const load = S.loading.value;
  return <div class="gm-picker">
    <button class="gm-drop" onClick={S.browse} disabled={!!load}>
      <Upload size={30} /><b>Choose a video, or drop one here</b>
      <span>MP4, MKV, MOV, AVI, WebM, WMV and more. Any length: only the part you pick is processed.</span>
      <span class="row muted"><ClipboardPaste size={13} />Copied a video file? Press <Kbd>Ctrl</Kbd><Kbd>V</Kbd></span>
    </button>
    {videos.length > 0 && <section><h3>From your library</h3><div class="gm-cards">{videos.map(a => <button key={a.id} class="gm-card" disabled={!!load} onClick={() => S.openSource({ mediaId: a.id })}>
      <span class="gm-card-thumb">{a.thumb ? <img src={a.thumb} alt="" loading="lazy" /> : <Film size={20} />}<i class="chip">{shortTime(a.duration)}</i></span><b class="ellipsis">{a.name}</b></button>)}</div></section>}
    {projects?.length > 0 && <section><h3>From an edited project</h3><p class="muted">The project is rendered with its cuts, text and effects, and the GIF is made from that.</p><div class="gm-cards">{projects.filter(p => p.duration > 0).slice(0, 12).map(p => <button key={p.id} class="gm-card" disabled={!!load} onClick={() => S.openSource({ projectId: p.id })}>
      <span class="gm-card-thumb">{p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <Clapperboard size={20} />}<i class="chip">{shortTime(p.duration)}</i></span><b class="ellipsis">{p.name}</b></button>)}</div></section>}
  </div>;
}

const SHORTCUTS = [['Space', 'Play or pause the selection'], ['← →', 'Previous / next frame'], ['Shift + ← →', 'Back / forward one second'], ['I', 'Set the start at the playhead'], ['O', 'Set the end at the playhead'], ['Home / End', 'Go to the start / end of the selection'], ['L', 'Loop the selection'], ['C', 'Crop'], ['+ −', 'Zoom the timeline'], ['Z', 'Zoom to the selection'], ['0', 'Show the whole video'], ['G', 'Generate preview'], ['Ctrl + Enter', 'Create GIF'], ['Ctrl + V', 'Open a copied video file'], ['Esc', 'Cancel what is running']];
const openGifShortcuts = () => showDialog(() => <Modal title="Make GIF shortcuts"><div class="gm-keys">{SHORTCUTS.map(([k, t]) => <div key={k}><span class="kbd">{k}</span><span>{t}</span></div>)}</div></Modal>);

export function GifMaker() {
  const s = S.source.value, load = S.loading.value;
  const [dragging, setDragging] = useState(false);
  useEffect(() => { S.restore(); native?.setTitleColors?.({ color: '#0b0c10', symbolColor: '#c9ccd6' }); return S.watchPreview(); }, []);
  // A new video: playhead to the start of the selection, timeline showing all of it (or around the selection if it is long).
  useEffect(() => { if (!s) return; playing.value = false; time.value = S.sel.peek().from; cropTool.value = false; cropOnly.value = false; viewMode.value = 'source'; if (s.duration > 120) zoomToSelection(); else zoomFit(); }, [s?.id]);
  useEffect(() => {
    const key = e => {
      if (document.querySelector('.backdrop, .menu')) return;
      const t = e.target, typing = t.closest?.('input, textarea, select, [contenteditable]') && t.type !== 'range';
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (S.plan.value) S.createGif(); return; }
      if (e.key === 'Escape' && !typing) { if (S.exporting.value.status === 'running') S.cancelExport(); else if (S.preview.value.status === 'running') S.cancelPreview(); else if (S.loading.value?.cancel) S.loading.value.cancel(); return; }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || !S.source.value) return;
      const k = e.key, src = S.source.value, sel = S.sel.value;
      const act = { ' ': togglePlay, ArrowLeft: () => (e.shiftKey ? (seek(S.snap(time.value - 1))) : step(-1)), ArrowRight: () => (e.shiftKey ? seek(S.snap(time.value + 1)) : step(1)), i: () => S.setSel({ from: time.value }), o: () => S.setSel({ to: time.value }), Home: () => seek(sel.from), End: () => seek(Math.max(sel.from, sel.to - 1 / src.fps)),
        l: () => (looping.value = !looping.value), c: () => { viewMode.value = 'source'; cropOnly.value = false; cropTool.value = !cropTool.value; }, '+': () => zoomAt(0.625, time.value), '=': () => zoomAt(0.625, time.value), '-': () => zoomAt(1.6, time.value), z: zoomToSelection, 0: zoomFit, g: generate, '?': openGifShortcuts }[k.length === 1 ? k.toLowerCase() : k];
      if (act) { e.preventDefault(); if (t.closest?.('button')) t.blur(); act(); }
    };
    const paste = e => { if (e.target.closest?.('input, textarea')) return; S.pasteFiles(e); };
    window.addEventListener('keydown', key); document.addEventListener('paste', paste);
    return () => { window.removeEventListener('keydown', key); document.removeEventListener('paste', paste); };
  }, []);
  const onDrop = e => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files[0]; if (f) S.openSource({ file: f }); };
  const mode = viewMode.value;
  return <div class={`gifmaker ${dragging ? 'dragging' : ''}`} onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }} onDrop={onDrop}>
    <header class="titlebar">
      <button class="icon-btn" aria-label="Back" data-tip="Back" onClick={S.leaveGif}><ArrowLeft size={17} /></button>
      <Logo size={20} /><span class="title-name">Make GIF</span>
      {s && <span class="gm-source ellipsis" data-tip={s.path}>{s.name}<small class="muted"> {s.width}×{s.height} · {+s.fps.toFixed(2)} fps{s.vfr ? ' (variable)' : ''} · {G.clock(s.duration, { ms: false })} · {bytes(s.bytes)}</small></span>}
      <div class="grow drag" />
      {s && <button class="btn sm" onClick={S.browse}><Upload size={14} />Change video</button>}
      <button class="icon-btn" aria-label="Keyboard shortcuts" data-tip="Keyboard shortcuts" data-kbd="?" onClick={openGifShortcuts}><Keyboard size={17} /></button>
    </header>
    {load && <div class="gm-loading" role="status"><LoaderCircle size={15} class="spin" /><span class="grow">{load.text}{load.p > 0 ? ` ${Math.round(load.p * 100)}%` : ''}</span>{load.p !== undefined && <div style={{ width: 180 }}><Progress value={load.p} indeterminate={!(load.p > 0.005)} /></div>}{load.cancel && <button class="btn sm" onClick={load.cancel}>Cancel</button>}</div>}
    {!s ? <div class="gm-empty"><Picker /></div> : <div class="gm-body">
      <div class="gm-main">
        <div class="gm-viewbar">
          <Segmented label="View" value={mode} options={[['source', 'Video'], ['gif', 'GIF preview'], ['both', 'Side by side']]} onChange={v => (viewMode.value = v)} />
          <div class="grow" />
          {mode !== 'gif' && <>
            <button class={`btn sm ${cropTool.value && !cropOnly.value && mode === 'source' ? 'primary' : ''}`} aria-pressed={cropTool.value} data-tip="Drag a box around the part of the picture to keep" data-kbd="C" onClick={() => { viewMode.value = 'source'; cropOnly.value = false; cropTool.value = !cropTool.value; }}><Crop size={14} />Crop</button>
            {S.crop.value && mode === 'source' && <button class={`btn sm ${cropOnly.value ? 'primary' : ''}`} aria-pressed={cropOnly.value} data-tip="Show only the cropped region while it plays" onClick={() => (cropOnly.value = !cropOnly.value)}><Eye size={14} />Cropped view</button>}
          </>}
        </div>
        <div class={`gm-views ${mode}`}>
          {mode !== 'gif' && <div class="gm-view"><SourcePane cropView={mode === 'both' || cropOnly.value} showCropTool={mode === 'source'} />{mode === 'both' && <span class="gm-tag">Video</span>}</div>}
          {mode !== 'source' && <div class="gm-view"><PreviewPane />{mode === 'both' && <span class="gm-tag">GIF</span>}</div>}
        </div>
        <Transport />
        <Timeline />
      </div>
      <GifPanel onPreview={generate} />
    </div>}
    {dragging && <div class="drop-overlay"><Upload size={34} /><b>Drop to make a GIF from this video</b><span>The file is opened where it is, never copied</span></div>}
  </div>;
}
// "Generate preview" shows the result next to the video the first time it is asked for.
export function generate() { if (!S.plan.value) return; if (viewMode.value === 'source') viewMode.value = 'both'; S.makePreview(); }
