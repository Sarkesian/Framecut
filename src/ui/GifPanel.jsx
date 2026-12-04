// Make GIF: the settings panel — presets, size, motion, size limit, advanced encoding — and the output
// area with what the GIF will be, where it goes, progress and the finished file.
import { useEffect, useState } from 'preact/hooks';
import { Sparkles, FolderOpen, Play, Copy, Check, TriangleAlert, RotateCcw, Save, Trash2, ChevronDown, ChevronRight, Lock, LockOpen, Cpu, Eye, HardDrive, Info, X, Wand2 } from 'lucide-preact';
import { native } from '../lib/api.js';
import { bytes } from '../lib/format.js';
import { health, prefs } from '../lib/state.js';
import { Segmented, Select, Slider, Toggle, Progress, prompt, openMenu, confirm } from './kit.jsx';
import * as S from '../lib/gif.js';
import * as G from '../../shared/gif.mjs';

const BAD_NAME = /[<>:"/\\|?*\x00-\x1f]/g;
// A whole number you can type; applied when you leave the box or press Enter, and kept within its limits.
function Num({ value, min, max, onCommit, label, disabled, width = 76 }) {
  const [text, setText] = useState(null);
  const commit = () => { if (text === null) return; const n = Math.round(+text); setText(null); if (Number.isFinite(n) && text.trim() !== '') onCommit(Math.min(max, Math.max(min, n))); };
  return <input class="input mono" type="number" style={{ width }} aria-label={label} disabled={disabled} min={min} max={max} value={text ?? value} onInput={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.stopPropagation(); setText(null); setTimeout(() => e.target.blur()); } }} />;
}
const Chips = ({ label, value, options, onChange }) => <div class="lib-chips gm-chips" role="radiogroup" aria-label={label}>{options.map(o => { const [v, text, tip] = Array.isArray(o) ? o : [o, o]; return <button key={v} role="radio" aria-checked={value === v} class={`fchip ${value === v ? 'on' : ''}`} data-tip={tip} onClick={() => onChange(v)}>{text}</button>; })}</div>;
const Field = ({ label, tip, children, note }) => <div class="field"><label data-tip={tip}>{label}{tip && <Info size={11} class="gm-info" />}</label>{children}{note && <small class="muted">{note}</small>}</div>;
const elapsed = ms => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.max(ms < 1000 ? +(ms / 1000).toFixed(1) : s, 0)} s`; };
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

function Presets() {
  const s = S.settings.value, mine = S.userGifPresets.value;
  const save = async () => { const name = await prompt({ title: 'Save these settings as a preset', label: 'Preset name', value: '', ok: 'Save preset' }); if (name?.trim()) S.savePreset(name); };
  return <div class="gm-presets" role="radiogroup" aria-label="Preset">
    {[...G.GIF_PRESETS, ...mine].map(p => <button key={p.id} role="radio" aria-checked={s.preset === p.id} class={`gm-preset ${s.preset === p.id ? 'on' : ''}`} data-tip={p.id.startsWith('user-') ? 'Your preset. Right-click to delete' : p.hint} onClick={() => S.pickPreset(p)}
      onContextMenu={e => p.id.startsWith('user-') && openMenu(e, [{ text: `Delete “${p.name}”`, icon: Trash2, danger: true, onClick: async () => { if (await confirm({ title: `Delete the preset “${p.name}”?`, text: 'Your current settings stay as they are.', ok: 'Delete preset', danger: true })) S.deletePreset(p.id); } }])}>
      <b>{p.name}</b><small>{p.id.startsWith('user-') ? 'Saved by you' : p.hint}</small>{s.preset === p.id && <Check size={13} class="gm-preset-check" />}</button>)}
    <button class={`gm-preset save ${s.preset === 'custom' ? 'on' : ''}`} onClick={save} data-tip="Keep the current settings as a preset of your own"><b>{s.preset === 'custom' ? 'Custom' : 'Save as…'}</b><small><Save size={11} /> Save as a preset</small></button>
  </div>;
}

function CropFields() {
  const src = S.source.value, c = G.cleanCrop(S.crop.value, src), a = S.aspect.value, ratio = S.lockedRatio();
  const put = (k, v) => {
    const n = { x: c.x, y: c.y, w: c.w, h: c.h, [k]: v };
    if (ratio && k === 'w') n.h = Math.round(v / ratio); if (ratio && k === 'h') n.w = Math.round(v * ratio);
    if (ratio && (n.w > src.width || n.h > src.height)) { const f = Math.min(src.width / n.w, src.height / n.h); n.w = Math.floor(n.w * f); n.h = Math.floor(n.h * f); }
    S.setCrop(n);
  };
  return <Field label="Crop" tip="Keep only part of the picture — a corner of the screen, a window, one character. Press C to drag the box on the video.">
    <Chips label="Crop shape" value={a.id} options={G.GIF_ASPECTS.map(([id, text]) => [id, text, id === 'free' ? 'Any shape' : id === 'original' ? 'The whole picture' : id === 'custom' ? 'A shape you type' : `Locked to ${text}`])} onChange={id => S.setAspect(id)} />
    {a.id === 'custom' && <div class="row gm-inline"><span class="muted">Shape</span><Num label="Custom ratio width" value={a.w} min={1} max={999} width={60} onCommit={v => S.setAspect('custom', { w: v })} /><span class="muted">:</span><Num label="Custom ratio height" value={a.h} min={1} max={999} width={60} onCommit={v => S.setAspect('custom', { h: v })} /></div>}
    <div class="gm-xywh">
      {[['x', 'X', 0, src.width - 2], ['y', 'Y', 0, src.height - 2], ['w', 'W', 2, src.width], ['h', 'H', 2, src.height]].map(([k, text, min, max]) => <label key={k}><span>{text}</span><Num label={`Crop ${text}`} value={c[k]} min={min} max={max} width={68} onCommit={v => put(k, v)} /></label>)}
      <button class="icon-btn sm" aria-label={ratio ? 'Unlock the shape' : 'Lock the shape'} aria-pressed={!!ratio} data-tip={ratio ? 'Shape is locked. Click to resize freely' : 'Lock this shape while resizing'} onClick={() => (ratio ? S.setAspect('free') : S.setAspect('custom', { w: c.w, h: c.h }))}>{ratio ? <Lock size={14} /> : <LockOpen size={14} />}</button>
      <button class="btn sm ghost" disabled={c.full && a.id === 'free'} onClick={S.resetCrop}><RotateCcw size={12} />Reset</button>
    </div>
  </Field>;
}

function SizeFields({ p }) {
  const s = S.settings.value, long = Math.max(p.crop.w, p.crop.h);
  return <Field label="Size" tip="Pixels of the finished GIF. Size has the biggest effect on the file: half the width is roughly a third of the bytes.">
    <Chips label="Size" value={s.resolution} options={[['original', 'Original', `${p.crop.w}×${p.crop.h}, as cropped`], ...G.GIF_SIDES.filter(n => n < long).map(n => [n, String(n), `Long edge ${n} px`]), ['custom', 'Custom', 'Type the size']]} onChange={v => S.set(v === 'custom' ? { resolution: 'custom', customW: p.W, customH: p.H, customSide: 'w' } : { resolution: v })} />
    {s.resolution === 'custom' && <div class="row gm-inline">
      <Num label="Width in pixels" value={p.W} min={8} max={8192} onCommit={v => S.set({ customW: v, customSide: 'w' })} /><span class="muted">×</span>
      <Num label="Height in pixels" value={p.H} min={8} max={8192} onCommit={v => S.set({ customH: v, customSide: 'h' })} />
      <button class="icon-btn sm" aria-label={s.lockAspect ? 'Unlock the proportions' : 'Lock the proportions'} aria-pressed={s.lockAspect} data-tip={s.lockAspect ? 'Proportions are kept. Click to stretch freely' : 'Proportions are free: the picture may be stretched. Click to keep them'} onClick={() => S.set({ lockAspect: !s.lockAspect, customW: p.W, customH: p.H })}>{s.lockAspect ? <Lock size={14} /> : <LockOpen size={14} />}</button>
    </div>}
    <small class="muted mono">{p.W} × {p.H} px{p.enlarged ? ' · larger than the source: it will be scaled up' : ''}{s.resolution === 'custom' && !s.lockAspect && Math.abs(p.W / p.H - p.crop.w / p.crop.h) > 0.01 ? ' · stretched' : ''}</small>
  </Field>;
}

function MotionFields({ p }) {
  const s = S.settings.value, src = S.source.value, d = p.delays, gif = s.format === 'gif';
  const timingNote = p.limited === 'source' ? `Using ${+p.fps.toFixed(2)} fps: at this speed the video only has that many different frames each second.`
    : p.limited === 'format' ? `Using ${+p.fps.toFixed(2)} fps, the fastest ${gif ? 'a GIF' : 'this format'} plays reliably.`
    : gif && !d.exact ? `GIF times frames in hundredths of a second: ${d.lowMs} and ${d.highMs} ms frames are mixed to average ${+p.fps.toFixed(2)} fps.` : null;
  return <>
    <Field label="Frame rate" tip="Frames per second. More is smoother and larger; 15–20 suits most clips, 30 or more shows fast motion clearly.">
      <Slider label="Frames per second" value={s.fps === 'source' ? Math.min(G.GIF_FPS.max, src.fps) : s.fps} min={G.GIF_FPS.min} max={G.GIF_FPS.max} step={1} unit=" fps" onChange={v => S.set({ fps: v })} />
      <Chips label="Frame rate" value={s.fps} options={[10, 15, 20, 25, 30, 50, ['source', 'Source', `The video’s own ${+src.fps.toFixed(2)} fps (at most 50)`]]} onChange={v => S.set({ fps: v })} />
      {timingNote && <small class="muted">{timingNote}</small>}
    </Field>
    <Field label="Speed" tip="Slow motion or fast forward. The GIF gets longer or shorter by the same factor.">
      <Slider label="Playback speed" value={s.speed} min={G.GIF_SPEED.min} max={G.GIF_SPEED.max} step={0.05} def={1} fmt={v => +v.toFixed(2) + '×'} onChange={v => S.set({ speed: v })} />
      <Chips label="Speed" value={s.speed} options={[[0.25, '0.25×'], [0.5, '0.5×'], [1, '1×'], [1.5, '1.5×'], [2, '2×'], [4, '4×']]} onChange={v => S.set({ speed: v })} />
    </Field>
    <div class="field-row">
      <Field label="Direction" tip="Reverse plays backwards. Ping-pong plays forwards then backwards, which always loops smoothly.">
        <Select label="Direction" value={s.direction} options={[['normal', 'Normal'], ['reverse', 'Reverse'], ['pingpong', 'Ping-pong']]} onChange={v => S.set({ direction: v })} />
      </Field>
      <Field label="Looping" tip="How many times the GIF plays before it stops.">
        <div class="row"><Select label="Looping" value={s.loop} options={[['infinite', 'Forever'], ['once', 'Once'], ['count', 'A number of times']]} onChange={v => S.set({ loop: v })} />{s.loop === 'count' && <Num label="Times to play" value={s.loopCount} min={1} max={1000} width={64} onCommit={v => S.set({ loopCount: v })} />}</div>
      </Field>
    </div>
  </>;
}

function TargetFields({ p }) {
  const s = S.settings.value, r = S.preview.value.result, fresh = S.previewFresh.value;
  return <div class="gm-target">
    <Toggle label={<span class="row"><HardDrive size={14} />Keep the file under a size</span>} on={s.target} onChange={v => S.set({ target: v })} hint="FrameCut encodes, measures the real file and, if it is too big, lowers the settings and encodes again until it fits." />
    {s.target && <>
      <div class="row gm-inline"><input class="input mono" style={{ width: 84 }} type="number" min="0.05" step="0.5" aria-label="Size limit in megabytes" value={s.targetMB} onChange={e => { const n = +e.target.value; if (n > 0) S.set({ targetMB: n }); }} /><span class="muted">MB</span>
        <Chips label="Size limit" value={s.targetMB} options={G.GIF_TARGETS.map(m => [m, m + ' MB'])} onChange={v => S.set({ targetMB: v })} /></div>
      <Field label="Give up last" tip="When the GIF is too big, the other two are lowered first and this one only if nothing else is left.">
        <Segmented label="Give up last" value={s.targetKeep} options={[['resolution', 'Size'], ['fps', 'Frame rate'], ['colors', s.format === 'gif' ? 'Colors' : 'Quality']]} onChange={v => S.set({ targetKeep: v })} />
      </Field>
      {/* Only a preview of the whole selection is the real file; a sample can only suggest what the limit will need. */}
      {fresh && r?.target && r.actual && <small class={r.target.met ? 'muted' : 'warnc'}>{r.target.met ? (r.target.changes.length ? `Measured: it fits, using ${r.target.changes.join(', ')}.` : 'Measured: these settings already fit.') : `Measured: even at the lowest settings (${r.width}×${r.height}, ${+r.fps.toFixed(1)} fps) this is over ${s.targetMB} MB. Shorten the selection, or try WebP.`}</small>}
      {fresh && r?.target && !r.actual && <small class="muted">Estimate from a sample, not yet verified: {r.target.met ? (r.target.changes.length ? `fitting will probably need ${r.target.changes.join(', ')}` : 'these settings will probably fit') : `${s.targetMB} MB may be out of reach for a selection this long`}. Create {s.format === 'webp' ? 'WebP' : 'GIF'} measures the real file.</small>}
      {!fresh && <small class="muted">Whether {s.targetMB} MB can be reached is only known after encoding. The result always shows the real size.</small>}
      {p.frames > 1500 && <small class="muted">A long selection can take several encodes to fit.</small>}
    </>}
  </div>;
}

function Advanced({ p }) {
  const s = S.settings.value, gif = s.format === 'gif', enc = health.value.encoders || {};
  const hwPath = G.hardwarePath(p, S.source.value.vcodec), hwOn = (prefs.value.hardware ?? 'auto') !== 'off';
  const ditherName = p.dither === 'none' ? 'none' : p.dither.startsWith('bayer') ? 'ordered (Bayer)' : 'error diffusion';
  return <section class="gm-adv">
    <button class="gm-adv-head" aria-expanded={S.advancedOpen.value} onClick={() => (S.advancedOpen.value = !S.advancedOpen.value)}>{S.advancedOpen.value ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<span class="grow">Advanced</span>
      <small class="muted">{gif ? `${p.colors} colors · ${ditherName}` : `quality ${p.webpQ}`} · {s.scaler}</small></button>
    {S.advancedOpen.value && <div class="gm-adv-body">
      <Field label="Format" tip="GIF plays everywhere. Animated WebP looks better and is much smaller, but some apps and sites do not accept it.">
        <Segmented label="Format" value={s.format} options={[['gif', 'GIF'], ['webp', 'Animated WebP']]} onChange={v => S.set({ format: v })} />
      </Field>
      <Field label="Colors" tip="A GIF has at most 256 colors. Fewer colors make a smaller file but show bands in gradients and skies." note={gif ? null : 'WebP keeps full color; this applies to GIF only.'}>
        <div class={gif ? '' : 'gm-off'} aria-disabled={!gif}><Segmented label="Colors" value={gif ? s.colors : null} options={G.GIF_COLORS.map(c => [c, String(c)])} onChange={v => gif && S.set({ colors: v })} /></div>
      </Field>
      <div class="field-row">
        <Field label="Dithering" tip="How missing colors are faked with patterns of dots. Error diffusion looks smoothest but adds grain that makes files bigger; ordered (Bayer) is steadier and keeps text and UI crisp; none is smallest and shows bands." note={gif ? (s.dither === 'auto' ? `Automatic: ${ditherName}` : null) : 'GIF only'}>
          <div class={gif ? '' : 'gm-off'} aria-disabled={!gif}><Select label="Dithering" value={s.dither} options={[['auto', 'Automatic'], ['diffusion', 'Error diffusion'], ['bayer', 'Ordered (Bayer)'], ['none', 'None']]} onChange={v => S.set({ dither: v })} /></div>
        </Field>
        <Field label="Scaling filter" tip="How the picture is resized. Lanczos is sharpest; bicubic is slightly softer; bilinear is soft and fast; nearest keeps hard pixel edges (for pixel art).">
          <Select label="Scaling filter" value={s.scaler} options={[['lanczos', 'Lanczos'], ['bicubic', 'Bicubic'], ['bilinear', 'Bilinear'], ['nearest', 'Nearest']]} onChange={v => S.set({ scaler: v })} />
        </Field>
      </div>
      <Field label="Optimization" tip={gif ? 'Quality builds the palette from every pixel and dithers finely. Balanced favours what moves and uses a steadier dither. Smallest also smooths grain so unchanged areas are not stored again. Slower modes do not exist: all take about the same time.' : 'Sets the WebP quality: 90, 75 or 55.'} note={s.optimize === 'auto' ? `Automatic chose “${p.mode}” for ${plural(p.frames, 'frame')} at ${p.W}×${p.H}.` : null}>
        <Segmented label="Optimization" value={s.optimize} options={[['auto', 'Automatic'], ['quality', 'Quality'], ['balanced', 'Balanced'], ['smallest', 'Smallest']]} onChange={v => S.set({ optimize: v })} />
      </Field>
      <Toggle label="Seamless loop" on={s.seamless && s.direction !== 'pingpong'} onChange={v => S.set({ seamless: v })} hint="Blends the end of the clip into its beginning so the loop has no visible jump. The GIF gets shorter by the blend." />
      {s.direction === 'pingpong' ? <small class="muted">Ping-pong already loops without a jump, so no blend is applied.</small>
        : s.seamless && <><Slider label="Blend length" value={s.crossfade} min={0.1} max={3} step={0.05} def={0.5} fmt={v => v.toFixed(2) + ' s'} onChange={v => S.set({ crossfade: v })} />
          <small class="muted">{p.fadeFrames ? `${plural(p.fadeFrames, 'frame')} blended; the GIF is ${(p.fadeFrames / p.fps).toFixed(2)} s shorter.` : 'The selection is too short to blend.'}</small></>}
      <Toggle label={<span class="row"><Cpu size={14} />Graphics card decoding {enc.nvenc ? <span class="chip accent">NVIDIA</span> : <span class="chip">not available</span>}</span>} on={s.hardware && !!enc.nvenc && hwOn} onChange={v => S.set({ hardware: v })} hint="Reads the video with the graphics card where that is faster. Making the GIF itself always uses the processor." />
      <small class="muted">{!enc.nvenc ? 'No NVIDIA card was found; the processor does the work.' : !hwOn ? 'Hardware acceleration is turned off in Preferences.' : !s.hardware ? 'Off: the processor decodes.' : hwPath === 'cuda-scale' ? 'This AV1 video will be decoded and resized on the card.' : hwPath === 'cuda' ? 'This AV1 video will be decoded on the card.' : `${String(S.source.value.vcodec || 'This format').toUpperCase()} is read by the processor: for this format the card made no measurable difference. It helps with AV1.`}</small>
      <button class="btn sm ghost" style={{ marginTop: 8 }} onClick={S.resetSettings}><RotateCcw size={12} />Reset all settings</button>
    </div>}
  </section>;
}

// What the GIF will be. Sizes say plainly whether they are a guess, scaled up from a preview, or measured.
function Summary({ p }) {
  const pv = S.preview.value, r = pv.result, fresh = S.previewFresh.value, s = S.settings.value;
  const size = fresh && r ? (r.actual ? { kind: 'actual', text: bytes(r.bytes), note: 'Measured: the preview is the whole file' } : { kind: 'estimate', text: '≈ ' + bytes(r.estimateBytes), note: `Estimated from a real ${G.clock(r.sampleLen, { ms: false })} sample` })
    : { kind: 'rough', text: '≈ ' + bytes(G.roughBytes(p)), note: 'Rough estimate. Generate a preview for a measured one' };
  const w = fresh && r ? r.width : p.W, h = fresh && r ? r.height : p.H, fps = fresh && r ? r.fps : p.fps;
  return <div class="gm-summary" role="status" aria-label="Output">
    <div><span>Size</span><b class="mono">{w} × {h}</b></div>
    <div><span>Length</span><b class="mono">{G.clock(fresh && r ? r.fullDuration : p.duration)}</b></div>
    <div><span>Frame rate</span><b class="mono">{+fps.toFixed(2)} fps</b></div>
    <div><span>Frames</span><b class="mono">{(fresh && r ? r.fullFrames : p.frames).toLocaleString()}</b></div>
    <div class={`gm-size ${size.kind}`} data-tip={size.note}><span>{size.kind === 'actual' ? 'File size' : 'Estimated size'}</span><b class="mono">{size.text}</b><small>{size.note}</small></div>
    {s.target && <div class="gm-size"><span>Limit</span><b class="mono">{s.targetMB} MB</b></div>}
  </div>;
}

function SaveTo() {
  const o = S.output.value, name = S.fileName.value, [note, setNote] = useState(false);
  useEffect(() => { S.ensureFolder().catch(() => {}); }, []);
  return <div class="gm-save">
    <div class="field"><label for="gif-file-name">File name</label>
      <div class="name-box"><input id="gif-file-name" class="input" aria-label="File name" spellcheck={false} autoComplete="off" value={name} onFocus={e => e.target.select()}
        onInput={e => { const clean = e.target.value.replace(BAD_NAME, ''); setNote(clean !== e.target.value); S.output.value = { ...o, name: clean.slice(0, 160), auto: false }; }} /><span class="name-ext mono">.{S.ext.value}</span>
        {!o.auto && <button class="icon-btn sm" aria-label="Name it automatically" data-tip="Name it automatically from the video and the time" onClick={() => { setNote(false); S.output.value = { ...o, name: '', auto: true }; }}><Wand2 size={13} /></button>}</div>
      {note && <small class="warnc">File names can’t contain {'< > : " / \\ | ? *'}; those characters were left out.</small>}
      {!o.auto && !o.name.trim() && <small class="warnc">Type a name, or it is named automatically.</small>}
    </div>
    <div class="field"><label>Save to</label><div class="row"><input class="input mono grow" aria-label="Folder" spellcheck={false} value={o.folder} onInput={e => (S.output.value = { ...o, folder: e.target.value })} />{native && <button class="btn" onClick={S.chooseFolder}><FolderOpen size={15} />Browse</button>}</div></div>
  </div>;
}

function Result({ r, ms }) {
  const kind = r.format === 'webp' ? 'WebP' : 'GIF', delays = r.delayMs.map(d => d.ms + ' ms').join(' and ');
  return <div class="gm-result" role="status">
    <div class="row"><span class="done-badge"><Check size={16} /></span><div class="grow ellipsis"><b class="ellipsis">{r.output.split(/[\\/]/).pop()}</b><div class="muted">Your {kind} is ready</div></div><button class="icon-btn sm" aria-label="Dismiss" onClick={() => (S.exporting.value = { status: 'idle' })}><X size={14} /></button></div>
    <div class="gm-result-facts">
      <div><span>File size</span><b class="mono">{bytes(r.bytes)}</b><small>{r.bytes.toLocaleString()} bytes, measured</small></div>
      <div><span>Picture</span><b class="mono">{r.width} × {r.height}</b><small>{r.colors ? `${r.colors} colors` : `quality ${r.quality}`}</small></div>
      <div><span>Motion</span><b class="mono">{plural(r.frames, 'frame')}, {G.clock(r.duration)}</b><small>{+r.fps.toFixed(2)} fps ({delays} per frame)</small></div>
      <div><span>Plays</span><b>{r.plays ? (r.plays === 1 ? 'Once' : `${r.plays} times`) : 'Forever'}</b><small>Made in {elapsed(ms)}{r.reused ? ' (from the preview)' : ''}{r.hwaccel ? ', decoded on the graphics card' : ''}</small></div>
    </div>
    {r.target && (r.target.met
      ? <div class="export-line ok"><Check size={14} />Under your {r.target.mb} MB limit{r.target.changes.length ? `, using ${r.target.changes.join(', ')}` : ' with your settings unchanged'}{r.target.attempts.length > 1 ? ` (${r.target.attempts.length} encodes)` : ''}.</div>
      : <div class="notice warn compact"><TriangleAlert size={15} /><div>This file is <b>{bytes(r.bytes)}</b>, over your {r.target.mb} MB limit. {r.target.floors ? `It was reduced as far as FrameCut goes (${r.width}×${r.height}, ${+r.fps.toFixed(1)} fps${r.colors ? `, ${r.colors} colors` : ''}) and that is the smallest result.` : `It did not fit within ${r.target.attempts.length} encodes.`} Shorten the selection{r.format === 'gif' ? ', or switch to WebP in Advanced' : ''}.</div></div>)}
    {r.hwFallback && <small class="muted">The graphics card could not decode this video, so the processor did.</small>}
    <div class="row gm-result-actions">
      <button class="btn primary" onClick={() => native?.openPath(r.output)} disabled={!native}><Play size={14} />Open</button>
      <button class="btn" onClick={() => native?.showInFolder(r.output)} disabled={!native}><FolderOpen size={14} />Show in folder</button>
      <button class="btn" onClick={() => S.copyResult(r.output)} data-tip="Copy the file, to paste into a chat, an email or a folder"><Copy size={14} />Copy</button>
    </div>
    <small class="muted">Change any setting and press Create again to make another version.</small>
  </div>;
}

function Running({ x }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 500); return () => clearInterval(t); }, []);
  // The estimate restarts with each encode a size limit needs, so it is taken from the current one.
  const [mark, setMark] = useState({ at: Date.now(), p: 0, msg: '' });
  useEffect(() => { if (x.msg !== mark.msg || x.p < mark.p) setMark({ at: Date.now(), p: x.p, msg: x.msg }); }, [x.msg, x.p]);
  const run = Date.now() - x.started, since = Date.now() - mark.at, eta = x.p > 0.04 && since > 1500 ? since / x.p * (1 - x.p) : null;
  return <div class="gm-running" role="status">
    <div class="row"><b class="grow ellipsis">{x.msg || 'Encoding…'}</b><span class="mono">{Math.round(x.p * 100)}%</span></div>
    <Progress value={x.p} indeterminate={x.p < 0.005} />
    <div class="row muted"><span class="grow">{elapsed(run)} so far</span>{eta !== null && <span>about {elapsed(eta)} left</span>}</div>
    <button class="btn danger block" onClick={S.cancelExport}>Cancel</button>
  </div>;
}

export function GifPanel({ onPreview }) {
  const p = S.plan.value, x = S.exporting.value, pv = S.preview.value, s = S.settings.value;
  if (!p) return <aside class="gm-panel" />;
  const mem = G.memoryPlan(p), kind = s.format === 'webp' ? 'WebP' : 'GIF';
  const heavy = p.frames * p.W * p.H > 2.5e9; // e.g. a minute of 1080p at 20 fps
  const blocked = mem.tooBig ? 'Too long to play backwards at this size' : null;
  return <aside class="gm-panel" aria-label="GIF settings">
    <div class="gm-scroll">
      <div class="gm-panel-title"><Sparkles size={15} /><b>Look</b><span class="muted">Start from a preset, change anything</span></div>
      <Presets />
      <SizeFields p={p} />
      <CropFields />
      <MotionFields p={p} />
      <TargetFields p={p} />
      <Advanced p={p} />
    </div>
    <div class="gm-foot">
      <Summary p={p} />
      {mem.tooBig && <div class="notice error compact"><TriangleAlert size={15} /><div>Playing backwards needs every frame in memory at once: about {(mem.reverseBytes / 1e9).toFixed(1)} GB here. Shorten the selection, lower the size or frame rate, or use normal direction.</div></div>}
      {!mem.tooBig && heavy && <div class="notice warn compact"><TriangleAlert size={15} /><div>{plural(p.frames, 'frame')} at {p.W}×{p.H} makes a very large {kind} that many apps will not open. A smaller size or a shorter selection usually works better.</div></div>}
      {x.status === 'running' ? <Running x={x} /> : <>
        {x.status === 'done' && <Result r={x.result} ms={x.ms} />}
        {x.status === 'error' && <div class="notice error"><TriangleAlert size={16} /><div><b>The {kind} was not created.</b><div style={{ whiteSpace: 'pre-line' }}>{x.error}</div>
          <div class="row" style={{ marginTop: 8 }}>{x.code === 'exists' ? <><button class="btn sm danger" onClick={() => S.createGif({ overwrite: true })}>Replace the existing file</button><button class="btn sm" onClick={() => { S.output.value = { ...S.output.value, name: '', auto: true }; S.exporting.value = { status: 'idle' }; }}>Use a new name</button></> : x.code === 'folder' ? (native && <button class="btn sm" onClick={async () => { await S.chooseFolder(); S.exporting.value = { status: 'idle' }; }}>Choose another folder</button>) : <button class="btn sm" onClick={() => S.createGif()}>Try again</button>}</div></div></div>}
        <SaveTo />
        <div class="row gm-actions">
          <label class="gm-auto" data-tip="Re-encode the preview by itself a moment after you stop changing things"><input type="checkbox" checked={S.autoPreview.value} onChange={e => (S.autoPreview.value = e.target.checked)} />Auto</label>
          <button class="btn" onClick={onPreview} disabled={pv.status === 'running' || !!blocked} data-tip="Encode a real preview with these settings" data-kbd="G">{pv.status === 'running' ? <><span class="spin gm-dot" />Previewing…</> : <><Eye size={15} />Generate preview</>}</button>
          <button class="btn primary lg grow gm-create" onClick={() => S.createGif()} disabled={!!blocked} data-tip={blocked || `Encode and save the ${kind}`} data-kbd="Ctrl+Enter"><Sparkles size={16} />Create {kind}</button>
        </div>
      </>}
    </div>
  </aside>;
}
