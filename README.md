# Live Photo Video Extractor (PWA)

A progressive web app that extracts the video from iPhone Live Photos — entirely in the browser — and can share it straight to Photos or a video editor's timeline via the Web Share API.

## Features

- Extract video from `.livp` packages (ZIP: HEIC + MOV).
- Pair exported originals (`.heic`/`.jpg` + `.mov` selected together).
- Scan single HEIC/HEIF/JPEG files for embedded video tracks (Motion Photo style).
- Accept standalone `.mov` / `.mp4` exports directly.
- Preview each extracted video, download it, or **share it** with `navigator.share({ files })`.
- 100% client-side — no uploads, no server.
- Works offline after first load (service worker caches app shell + libraries).

## Share behavior on iPhone

- Tapping **📤 Share to Photos / Video Timeline** opens the iOS share sheet.
- Choose **Save Video** to add the clip to the Photos app.
- Choose **iMovie**, **CapCut**, or another editor to import it onto a timeline.
- Requires HTTPS (Vercel provides this) and a direct tap (user activation).
- Cancelling the sheet does nothing.

## Live Photo export on iPhone (before uploading)

1. **Save as Video**: Photos → Live Photo → Share → **Save as Video** → upload the `.mov`.
2. **Originals pair**: Photos → Live Photo → Share → **Export Unmodified Originals** → select both HEIC/JPEG and MOV together.
3. **LIVP**: drop the `.livp` file directly.

> A plain `.heic`/`.jpg` from Photos contains only the still image; the video is a separate `.mov`.

## Run locally

```bash
python3 -m http.server 8080
# or
npx serve .