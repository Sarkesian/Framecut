// Make GIF: state of the tab (source, selection, crop, settings), previews, exports and what is remembered.
import { signal, computed, effect, batch } from '@preact/signals';
import { api, waitJob, native } from './api.js';
import { route, prefs, savePrefs, toast, asset, saveNow, project as openedProject } from './state.js';
import { exportRasters } from '../engine/raster.js';
import { userPresets as captionPresets } from './captions.js';
import { normalizeProject, dimensions, projectDuration } from '../../shared/model.mjs';
import * as G from '../../shared/gif.mjs';

export const source = signal(null);          // the open video (see GifMaker.public on the service)
export const sel = signal({ from: 0, to: 0 }); // selected stretch, in source seconds
export const crop = signal(null);            // { x, y, w, h } in source pixels; null = whole frame
export const aspect = signal({ id: 'free', w: 16, h: 9 }); // crop shape lock
export const settings = signal(G.normalizeSettings());
export const loading = signal(null);         // { text, p, cancel } while a source is being opened or a project rendered
export const preview = signal({ status: 'idle' }); // idle | running | done | error (+ result, key, p, msg, error)
export const exporting = signal({ status: 'idle' }); // idle | running | done | error (+ p, msg, started, result, error, code)
export const output = signal({ folder: '', name: '', auto: true });
export const autoPreview = signal(true);
export const advancedOpen = signal(false);
export const userGifPresets = signal([]);

export const plan = computed(() => { const s = source.value; return s && sel.value.to > sel.value.from ? G.plan({ src: s, from: sel.value.from, to: sel.value.to, crop: crop.value, settings: settings.value }) : null; });
const requestOf = () => ({ sourceId: source.value.id, from: sel.value.from, to: sel.value.to, crop: crop.value, settings: settings.value });
// Identifies what a preview was made from, to tell when the settings have moved on.
export const requestKey = computed(() => (source.value ? JSON.stringify([source.value.id, +sel.value.from.toFixed(4), +sel.value.to.toFixed(4), G.cleanCrop(crop.value, source.value), settings.value]) : ''));
export const previewFresh = computed(() => preview.value.status === 'done' && preview.value.key === requestKey.value);

// ---------- What is remembered between sessions ----------
let restored = false;
export function restore() {
  if (restored) return; restored = true;
  const g = prefs.value.gif || {};
  batch(() => {
    settings.value = G.normalizeSettings({ ...g.settings, hardware: g.settings?.hardware ?? (prefs.value.hardware ?? 'auto') !== 'off' });
    autoPreview.value = g.autoPreview !== false; advancedOpen.value = !!g.advancedOpen;
    userGifPresets.value = Array.isArray(g.userPresets) ? g.userPresets.filter(p => p?.id && p.name && p.set) : [];
    output.value = { folder: g.outputDir || '', name: '', auto: true };
  });
  let timer;
  effect(() => {
    const data = { settings: settings.value, autoPreview: autoPreview.value, advancedOpen: advancedOpen.value, userPresets: userGifPresets.value, outputDir: output.value.folder || null };
    clearTimeout(timer); timer = setTimeout(() => { if (JSON.stringify(prefs.peek().gif || null) !== JSON.stringify(data)) savePrefs({ gif: data }).catch(e => toast('Your GIF settings could not be saved: ' + e.message, 'error')); }, 600);
  });
}
// Any manual change turns the preset into "Custom"; picking a preset fills in its settings.
export const set = patch => { settings.value = G.normalizeSettings({ ...settings.value, preset: 'custom', ...patch }); };
export const pickPreset = p => { settings.value = G.applyPreset(settings.value, p); };
export const resetSettings = () => { settings.value = G.normalizeSettings({ hardware: settings.value.hardware }); };
export function savePreset(name) {
  const clean = String(name || '').trim().slice(0, 40); if (!clean) return null;
  const p = { id: 'user-' + Date.now().toString(36), name: clean, hint: 'Your preset', set: Object.fromEntries(G.PRESET_KEYS.map(k => [k, settings.value[k]])) };
  userGifPresets.value = [...userGifPresets.value.filter(x => x.name.toLowerCase() !== clean.toLowerCase()), p];
  settings.value = { ...settings.value, preset: p.id }; return p;
}
export const deletePreset = id => { userGifPresets.value = userGifPresets.value.filter(p => p.id !== id); if (settings.value.preset === id) settings.value = { ...settings.value, preset: 'custom' }; };

// ---------- Opening things ----------
export function openGif(what) { restore(); if (route.value.name !== 'gif') route.value = { name: 'gif', back: route.value }; if (what) return openSource(what); }
export async function leaveGif() { cancelPreview(); const back = route.value.back; route.value = back?.name === 'editor' && openedProject.value ? back : { name: 'home' }; }
async function adopt(next, range) {
  const old = source.peek();
  cancelPreview();
  batch(() => {
    source.value = next; crop.value = null; aspect.value = { id: 'free', w: 16, h: 9 };
    const from = Math.max(0, Math.min(range?.from ?? 0, next.duration - 0.05)), to = Math.min(next.duration, range?.to ?? from + Math.min(next.duration, 5));
    sel.value = { from, to: Math.max(to, Math.min(next.duration, from + 0.1)) };
    preview.value = { status: 'idle' }; exporting.value = { status: 'idle' }; output.value = { ...output.peek(), name: '', auto: true };
  });
  if (old && old.id !== next.id) api('/api/gif/source/' + old.id, undefined, 'DELETE').catch(() => {});
}
// what: { path } | { file } (a dropped or pasted File) | { mediaId, from, to } | { project } (a project object) | { projectId }
export async function openSource(what) {
  if (loading.value) return;
  try {
    if (what.project || what.projectId) return await openProjectSource(what);
    loading.value = { text: 'Opening video…' };
    let req = what;
    if (what.file) {
      const p = native?.pathForFile?.(what.file);
      if (p) req = { path: p };
      else { // no path available (browser): bring the file into the library, then use it from there
        const form = new FormData(); form.append('files', what.file);
        const r = await fetch('/api/media/upload', { method: 'POST', body: form }), d = await r.json(); if (!r.ok) throw Error(d.error);
        if (!d.assets.length) throw Error(d.errors[0]?.error || 'That file could not be opened.');
        req = { mediaId: d.assets[0].id };
      }
    }
    await adopt(await api('/api/gif/source', { path: req.path, mediaId: req.mediaId }), what);
  } catch (e) { toast(e.message, 'error'); }
  finally { loading.value = null; }
}
// An edited project is rendered once with the editor's own export and then used like any other video.
async function openProjectSource(what) {
  const stop = new AbortController();
  loading.value = { text: 'Rendering your project…', p: 0, cancel: () => stop.abort() };
  try {
    if (what.project) await saveNow();
    const p = normalizeProject(what.project || await api('/api/projects/' + what.projectId));
    if (!p.clips.length || !projectDuration(p)) throw Error('That project’s timeline is empty.');
    const missing = p.clips.filter(c => c.mediaId && (!asset(c.mediaId) || asset(c.mediaId).missing));
    if (missing.length) throw Error(`${missing.length} clip${missing.length > 1 ? 's are' : ' is'} missing media in “${p.name}”. Relink in the editor first.`);
    const [W, H] = dimensions(p.settings.ratio, p.settings.resolution);
    const rasters = await exportRasters(p, W, H, id => asset(id), { captionPresets: captionPresets() });
    const { job } = await api('/api/gif/flatten', { project: p, rasters });
    const r = await waitJob(job, (pp, msg) => { loading.value = { ...loading.peek(), p: pp, text: msg && msg !== 'Rendering…' ? msg : 'Rendering your project…' }; }, stop.signal);
    await adopt(await api('/api/gif/source', { path: r.output, name: p.name, project: true }));
  } catch (e) { if (!e.cancelled) toast(e.message, 'error'); }
  finally { loading.value = null; }
}
export async function browse() {
  if (native) { const [p] = await native.openFiles({ title: 'Choose a video', filters: [{ name: 'Video', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'avi', 'webm', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp', 'mxf', 'gif'] }, { name: 'All files', extensions: ['*'] }] }) || []; if (p) await openSource({ path: p }); return; }
  const input = document.createElement('input'); input.type = 'file'; input.accept = 'video/*,.mkv,.mov,.avi,.wmv,.flv'; input.onchange = () => input.files[0] && openSource({ file: input.files[0] }); input.click();
}
// A file copied in Explorer: Chromium hands it over in the paste event; the shell is asked as a fallback.
export async function pasteFiles(e) {
  const files = [...(e?.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); return openSource({ file: files[0] }); }
  const paths = await native?.clipboardFiles?.().catch(() => []);
  if (paths?.length) return openSource({ path: paths[0] });
}

// ---------- Selection ----------
const frame = () => 1 / (source.value?.fps || 30);
export const snap = t => { const f = frame(); return Math.round(t / f) * f; };
export function setSel(patch) {
  const s = source.value; if (!s) return; const f = frame();
  let from = patch.from ?? sel.value.from, to = patch.to ?? sel.value.to;
  from = Math.max(0, Math.min(snap(from), s.duration - f)); to = Math.max(0, Math.min(snap(to), s.duration));
  // Moving one end past the other pushes the other along rather than being refused.
  if (to - from < f) { if (patch.from !== undefined && patch.to === undefined) to = Math.min(s.duration, from + f); else from = Math.max(0, to - f); }
  sel.value = { from, to };
}

// ---------- Crop ----------
export function setCrop(next) { const s = source.value; if (!s) return; const c = G.cleanCrop(next, s); crop.value = c.full ? null : { x: c.x, y: c.y, w: c.w, h: c.h }; }
export function setAspect(id, custom) {
  const s = source.value; if (!s) return;
  const a = { ...aspect.value, id, ...(custom || {}) }; aspect.value = a;
  if (id === 'free') return;
  if (id === 'original') { crop.value = null; return; }
  const r = G.aspectValue(id, s, a); if (r) setCrop(G.cropForAspect(r, s));
}
export const lockedRatio = () => { const a = aspect.value, s = source.value; return !s || a.id === 'free' ? null : G.aspectValue(a.id, s, a); };
export function resetCrop() { batch(() => { crop.value = null; aspect.value = { ...aspect.value, id: 'free' }; }); }

// ---------- Preview ----------
let previewRun = 0, previewJob = null, previewTimer;
export function cancelPreview() { clearTimeout(previewTimer); previewRun++; if (previewJob) { api('/api/jobs/' + previewJob, undefined, 'DELETE').catch(() => {}); previewJob = null; } if (preview.peek().status === 'running') preview.value = { status: 'idle' }; }
export async function makePreview() {
  if (!plan.value) return;
  clearTimeout(previewTimer); const run = ++previewRun, key = requestKey.value, started = Date.now();
  if (previewJob) { api('/api/jobs/' + previewJob, undefined, 'DELETE').catch(() => {}); previewJob = null; }
  preview.value = { ...preview.peek(), status: 'running', p: 0, msg: 'Rendering preview…', error: null };
  try {
    const r = await api('/api/gif/preview', requestOf());
    let result = r.result;
    if (!result) { previewJob = r.job; result = await waitJob(r.job, (p, msg) => { if (run === previewRun) preview.value = { ...preview.peek(), p, msg: msg || 'Rendering preview…' }; }); }
    if (run !== previewRun) return;
    previewJob = null; preview.value = { status: 'done', result, key, ms: Date.now() - started };
  } catch (e) {
    if (run !== previewRun) return; previewJob = null;
    preview.value = e.cancelled ? { status: 'idle' } : { status: 'error', error: e.message };
  }
}
// Changes are previewed after a pause, so dragging a slider or a marker starts one encode, not dozens.
export function watchPreview() {
  return effect(() => {
    const key = requestKey.value, on = autoPreview.value;
    clearTimeout(previewTimer);
    if (!on || !key || !plan.peek() || exporting.peek().status === 'running') return;
    if (preview.peek().status === 'done' && preview.peek().key === key) return;
    previewTimer = setTimeout(() => makePreview(), 900);
  });
}

// ---------- Output ----------
export const ext = computed(() => settings.value.format);
export const fileName = computed(() => { const o = output.value, s = source.value; return o.auto || !o.name.trim() ? (s ? G.autoName(s.name, sel.value.from, sel.value.to) : '') : o.name; });
export async function ensureFolder() { if (output.peek().folder) return output.peek().folder; const r = await api(`/api/gif/default-path?name=x&ext=${ext.value}`); output.value = { ...output.peek(), folder: r.folder }; return r.folder; }
export async function chooseFolder() { if (!native) return; const f = await native.chooseFolder({ title: 'Save GIFs to', defaultPath: output.value.folder || undefined }); if (f) output.value = { ...output.value, folder: f }; }

let exportJob = null;
export async function createGif({ overwrite = false } = {}) {
  if (!plan.value || exporting.value.status === 'running') return;
  cancelPreview();
  const started = Date.now();
  exporting.value = { status: 'running', p: 0, msg: 'Starting…', started };
  try {
    const folder = await ensureFolder(), o = output.value;
    // An automatic name never collides (the service adds a number); a typed name is used as typed and asked about.
    const target = o.auto || !o.name.trim() ? (await api(`/api/gif/default-path?name=${encodeURIComponent(fileName.value)}&ext=${ext.value}&folder=${encodeURIComponent(folder)}`)).path : `${folder.replace(/[\\/]+$/, '')}\\${o.name.trim()}.${ext.value}`;
    const { job } = await api('/api/gif/export', { ...requestOf(), output: target, overwrite });
    exportJob = job;
    const result = await waitJob(job, (p, msg) => { exporting.value = { ...exporting.peek(), p, msg: msg || 'Encoding…' }; });
    exporting.value = { status: 'done', result, ms: Date.now() - started };
  } catch (e) {
    if (e.cancelled) { exporting.value = { status: 'idle' }; toast('Cancelled. Nothing was saved.'); }
    else exporting.value = { status: 'error', error: e.message, code: e.code || null };
  } finally { exportJob = null; }
}
export const cancelExport = () => { if (exportJob) api('/api/jobs/' + exportJob, undefined, 'DELETE').catch(() => {}); };
export async function copyResult(path) { try { await api('/api/gif/copy', { path }); toast('Copied. Paste it into a chat, an email or a folder.'); } catch (e) { toast('Copying failed: ' + e.message, 'error'); } }
