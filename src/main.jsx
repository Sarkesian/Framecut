import { render } from 'preact';
import { useEffect } from 'preact/hooks';
import './styles/app.css';
import './styles/home.css';
import './styles/editor.css';
import './styles/timeline.css';
import './styles/studio.css';
import './styles/library.css';
import './styles/fonts.css';
import './styles/captions.css';
import './styles/gif.css';
import { route, prefs, health, fonts, userLuts, refreshMedia, openProject, media, setJobs, toast } from './lib/state.js';
import { api } from './lib/api.js';
import { installTooltips, TooltipHost, MenuHost, DialogHost, ToastHost } from './ui/kit.jsx';
import { Home } from './ui/Home.jsx';
import { Editor } from './ui/Editor.jsx';
import { installExitGuard } from './ui/exitGuard.jsx';
import * as gifUi from './ui/GifMaker.jsx';
import * as gifMod from './lib/gif.js';
import * as stateMod from './lib/state.js';
import * as editMod from './lib/edit.js';
import * as studioMod from './ui/Studio.jsx';
import * as whisperMod from './lib/whisper.js';
import * as captionsMod from './lib/captions.js';
import * as rasterMod from './engine/raster.js';
import * as dragMod from './lib/drag.js';
import * as keysMod from './lib/keyedit.js';
import * as viewportMod from './lib/viewport.js';
import * as uiMod from './lib/uiprefs.js';
import * as creativeMod from './lib/creative.js';
// Automation hooks used by the end-to-end tests.
window.__fc = { state: stateMod, edit: editMod, studio: studioMod, api, drag: dragMod, keys: keysMod, viewport: viewportMod, ui: uiMod, whisper: whisperMod, captions: captionsMod, raster: rasterMod, creative: creativeMod, gif: gifMod, gifUi };

function App() {
  useEffect(() => {
    // Poll the library while thumbnails, waveforms or proxies are being prepared, and background jobs.
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const list = await api('/api/jobs'); setJobs(list);
        const busy = list.some(j => ['queued', 'running'].includes(j.status)) || [...media.value.values()].some(a => !a.missing && ((a.video && a.kind !== 'image' && !a.strip) || (a.audio && !a.wave) || a.proxyPending));
        if (busy) await refreshMedia();
        setTimeout(tick, busy ? 1000 : 2500);
      } catch { setTimeout(tick, 4000); }
    };
    tick(); return () => { stop = true; };
  }, []);
  return <>
    {route.value.name === 'editor' ? <Editor key={route.value.id} /> : route.value.name === 'gif' ? <gifUi.GifMaker /> : <Home />}
    <DialogHost /><MenuHost /><TooltipHost /><ToastHost />
  </>;
}

async function boot() {
  installTooltips(); installExitGuard();
  document.addEventListener('contextmenu', e => { if (!e.target.closest('input,textarea')) e.preventDefault(); });
  // Dropping files anywhere outside a drop zone must never navigate away.
  for (const ev of ['dragover', 'drop']) window.addEventListener(ev, e => { if (!e.defaultPrevented) e.preventDefault(); });
  try {
    const [p, h] = await Promise.all([api('/api/preferences'), api('/api/health')]);
    prefs.value = p; health.value = h;
    await refreshMedia();
    api('/api/fonts').then(f => { fonts.value = f; for (const u of f.user) new FontFace(u.family, `url(${u.url})`).load().then(face => document.fonts.add(face)).catch(() => {}); }).catch(() => {});
    api('/api/luts').then(l => (userLuts.value = l)).catch(() => {});
    const params = new URLSearchParams(location.search);
    if (params.get('project')) await openProject(params.get('project')).catch(e => toast(e.message, 'error'));
  } catch (e) { document.getElementById('app').innerHTML = `<div style="padding:40px;font:14px Segoe UI;color:#eee">FrameCut could not start: ${String(e.message).replace(/</g, '&lt;')}</div>`; return; }
  render(<App />, document.getElementById('app'));
}
boot();
