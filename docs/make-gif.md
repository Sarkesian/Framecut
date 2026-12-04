# Make GIF

Turns part of a video into an animated GIF (or animated WebP) on this computer. Open it from **Make GIF**
on the start screen, or from the editor's **File** menu (*Make GIF from this project…* / *from the selected
clip…*).

Three steps are enough: choose a video, mark the part you want, press **Create GIF**.

## How it is built

| File | Responsibility |
| --- | --- |
| `shared/gif.mjs` | Settings, presets, output size and timing, the FFmpeg arguments, the size-limit search. Pure; used by the UI and the service. |
| `desktop/gif.cjs` | The service: sources, single frames, playback copies, preview and export jobs, reading back what was written. |
| `desktop/server.cjs` | `/api/gif/*` routes and two job lanes (`gif`, `gifpreview`). |
| `src/lib/gif.js` | State of the tab and what is remembered (`preferences.json` → `gif`). |
| `src/ui/GifMaker.jsx`, `src/ui/GifPanel.jsx`, `src/styles/gif.css` | Viewer, crop, timeline, settings, output. |
| `tests/gif.test.cjs`, `tests/gif-journey.cjs` | Real encodes checked by parsing the output; the whole flow in the desktop app. |

One builder (`plan` → `encodeArgs`) makes the command for the preview, the export and every step of the
size search, so a preview is produced by exactly the arguments the export uses. When a preview covers the
whole selection, **Create GIF** saves that very file.

### Large and long videos

A source is opened where it is and only probed. It is not added to the media library, so no proxy,
waveform or filmstrip of the whole file is made. The viewer streams the file with range requests.
Timeline thumbnails are single keyframe seeks, fetched for the visible part only and cancelled when the
view moves on. Encoding seeks to the selection before decoding (`-ss` before `-i`), so a few seconds of a
multi-hour file cost a few seconds.

Videos Chromium cannot play (WMV, most AVI, ProRes…) get a 720p playback copy of the selected stretch only
(at most 15 minutes), and exact still frames while scrubbing outside it.

An edited project becomes a source by rendering it once with the editor's own export (H.264, high
quality) into the cache; that file is removed when another video is opened or FrameCut restarts.

### Encoding

GIF: `setpts → fps → crop → scale → [reverse | ping-pong | loop blend] → palettegen → paletteuse`.

- The palette is generated from the processed frames and applied in the same run. That keeps every frame
  in memory until the palette is known, so above 1.2 GB of frames the palette is made in a first pass
  instead (the result is byte-identical; the source is decoded twice).
- `paletteuse` always uses `diff_mode=rectangle`, so only the changed region of each frame is re-dithered;
  FFmpeg's GIF encoder stores only that region and marks unchanged pixels transparent.
- Optimization: *Quality* builds the palette from whole frames (`stats_mode=full`) and uses the finest
  dither; *Balanced* weights the palette toward what moves (`stats_mode=diff`) with a steadier ordered
  dither; *Smallest* adds a light denoise (`hqdn3d`) so grain does not defeat the unchanged-pixel
  optimisation. *Automatic* picks by frames × pixels (≤ 25 M quality, ≤ 150 M balanced, else smallest).
- Frame rate is never raised above what the source can supply at the chosen speed (no duplicated frames),
  nor above 50 fps: browsers slow down GIF frames shorter than 20 ms.
- GIF stores frame times in hundredths of a second. Rates that do not divide 100 (30, 24, 15…) are written
  as a mix of two neighbouring delays that averages out; the result card shows the delays actually written.
- Looping: forever writes loop count 0; *once* writes no loop block; *N times* writes N − 1 repeats (the
  count browsers read as "repeat after the first play"). WebP stores the number of plays directly.
- Ping-pong plays forward then back without repeating either end frame. Seamless loop cross-fades the end
  of the selection into its beginning and shortens the GIF by the blend.
- Reverse and ping-pong need the whole clip in memory; past 6 GB (or 40% of RAM) the export is refused
  with an explanation instead of being attempted.

WebP uses `libwebp_anim` (lossy, quality 90 / 75 / 55 by optimization). Colors and dithering do not apply
and are shown as such.

### Size limit

Every step is a real encode and the next step is chosen from its measured size: first the lean encoding
settings, then the two things the user did not ask to keep (colors, frame rate, size), each to a soft and
then a hard floor, and last the one they did. A step that under-delivers makes the next ask for more. A
result that fits with more than 20% to spare gives part of the last reduction back, once. At most eight
encodes. If the floors (96 px, 5 fps, 32 colors) are still too big, the smallest real file is kept and the
result says it is over the limit and why.

### Hardware

GIF and WebP encoding always runs on the CPU. NVIDIA decoding is used only where it measured faster.
Measurements on an i5-13600KF + RTX 4090 (the card was also in use by other software), 10 s of 4K60 to
1280 px wide at 20 fps, decode + resize only:

| Source | Software | NVIDIA decode + resize on the card |
| --- | --- | --- |
| H.264 | 2.7 s | 2.5 s (plain NVDEC with CPU resize: 3.8 s) |
| HEVC 8-bit | 2.7 s | 1.2 s |
| HEVC 10-bit | 3.7–4.8 s | 1.3 s |
| AV1 | 33–37 s | 1.8 s |

End to end, though, making the GIF (palette, dithering, LZW) is CPU work and dominates: 6 s of the same
4K60 footage to 640 px at 30 fps took 8.8 s with HEVC on the card and 8.2 s in software (single runs; two software
runs of the same job differed by up to 2 s), and resizing on the card gave a slightly larger file. So H.264 and HEVC stay on the CPU.
AV1 is decoded on the card (and resized there when the picture is uncropped and being made smaller),
because software AV1 decoding is the slow part. If the card fails, the encode is retried in software and
the result says so. *Preferences → hardware acceleration: off* disables it. Through the service, 4 s of 4K60
AV1 to 640 px at 30 fps took 9.2 s on the card (8.4 s cropped, decode only) against 23.9 s (21.8 s) in
software. The automated tests have no AV1 source, so they check only which path is chosen.

## Dependencies

None added. The bundled FFmpeg (`ffmpeg-static` 5.3.0, FFmpeg 6.1.1, GPL-3.0-or-later) already contains
the GIF encoder, `palettegen` / `paletteuse`, `libwebp_anim` and the CUDA filters.

## Tests

```powershell
node --test tests/gif.test.cjs
npm run build; node tests/gif-journey.cjs
```

`FRAMECUT_GIF_SAMPLE=<video>` adds a run on a real recording (read only). `FRAMECUT_GIF_CLIPBOARD=1` also
checks copy and paste, and replaces what is on the clipboard.

## Known limitations

- The GIF preview is played frame by frame with Chromium's `ImageDecoder`, so it shows what a Chromium
  browser shows. Other viewers time very short frames differently.
- "256 colors" is one palette for the whole GIF (per-frame palettes are not offered: they make much larger
  files and flicker in some viewers).
- A project used as a source goes through one H.264 render first, so it is one generation removed from
  the original media.
- Copy to clipboard and pasting a copied file are Windows-only.
- Sources with a rotation flag are probed with the rotated size; crop coordinates are in that orientation.
