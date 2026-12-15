# Live Photo Video Extractor (PWA)

A progressive web app that extracts the video from iPhone Live Photos — entirely in the browser.

## Supported inputs

| Format | Description |
|---|---|
| `.livp` | Live Photo Package (ZIP containing a HEIC still and a MOV video). |
| `.heic` + `.mov` (pair) | Classic two-file export from iOS. Select both files together. |
| Single `.heic` / `.heif` | Attempts to extract an embedded video track (Motion Photo–style containers). |

## How to run locally

```bash
# Using Python
python3 -m http.server 8080

# Or using Node
npx serve .