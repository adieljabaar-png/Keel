// ============================================================
// Live Photo Video Extractor — app.js
// ============================================================

// ===== DOM references =====
const statusEl = document.getElementById('status');
const resultsEl = document.getElementById('results');
const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const installBtn = document.getElementById('installBtn');

// ===== Library handles =====
let extractFromLivePhoto = null;
let JSZip = null;

// ===== Install prompt =====
let deferredPrompt = null;

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = event;
  if (installBtn) installBtn.hidden = false;
});

if (installBtn) {
  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    try {
      await deferredPrompt.userChoice;
    } catch (_) {
      // ignore
    }
    deferredPrompt = null;
    installBtn.hidden = true;
  });
}

// ===== Status & UI helpers =====
function setStatus(message, type = 'info') {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;
}

function clearResults() {
  if (!resultsEl) return;
  resultsEl.querySelectorAll('video').forEach((v) => {
    if (v.src && v.src.startsWith('blob:')) {
      URL.revokeObjectURL(v.src);
    }
  });
  resultsEl.innerHTML = '';
}

function createDownloadLink(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.textContent = `⬇️ Download ${filename}`;
  a.className = 'download-button';

  a.addEventListener('click', () => {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });

  return a;
}

// ===== Web Share API helpers =====
function inferVideoMime(filename, fallback = 'video/mp4') {
  const name = (filename || '').toLowerCase();
  if (name.endsWith('.mov')) return 'video/quicktime';
  if (name.endsWith('.mp4')) return 'video/mp4';
  return fallback || 'video/mp4';
}

function createShareableFile(blobOrFile, filename) {
  const safeName = filename || blobOrFile.name || 'live-photo-video.mov';
  const type = inferVideoMime(safeName, blobOrFile.type || '');
  return new File([blobOrFile], safeName, { type });
}

async function shareVideoFile(blobOrFile, filename) {
  const file = createShareableFile(blobOrFile, filename);

  if (typeof navigator.share !== 'function') {
    setStatus(
      'Sharing is not supported in this browser. Use the Download button instead.',
      'warning'
    );
    return;
  }

  const shareData = {
    files: [file],
    title: filename || file.name,
    text: 'Extracted from an iPhone Live Photo',
  };

  // Check file-sharing support before opening the sheet.
  if (typeof navigator.canShare === 'function' && !navigator.canShare(shareData)) {
    setStatus(
      'This browser cannot share video files. Use the Download button instead.',
      'warning'
    );
    return;
  }

  try {
    // Must be invoked synchronously from the click handler to keep user activation.
    await navigator.share(shareData);
    setStatus(
      'Shared. Choose “Save Video” to add it to Photos, or pick an editor (iMovie, CapCut…) to add it to a timeline.',
      'success'
    );
  } catch (err) {
    if (err && err.name === 'AbortError') {
      // User cancelled the share sheet — not an error.
      return;
    }
    console.error('Web Share failed:', err);
    setStatus(
      `Share failed: ${err.message || err.name}. Try the Download button.`,
      'error'
    );
  }
}

// ===== Add a video result to the DOM (Download + Share) =====
function addVideoResult(videoBlobOrFile, label, suggestedName = 'video.mov') {
  const item = document.createElement('div');
  item.className = 'result-item';

  const heading = document.createElement('h3');
  heading.textContent = label;
  item.appendChild(heading);

  const videoUrl = URL.createObjectURL(videoBlobOrFile);
  const video = document.createElement('video');
  video.src = videoUrl;
  video.controls = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.className = 'video-preview';
  item.appendChild(video);

  const actions = document.createElement('div');
  actions.className = 'result-actions';

  const downloadLink = createDownloadLink(videoBlobOrFile, suggestedName);
  actions.appendChild(downloadLink);

  if (typeof navigator.share === 'function') {
    const shareButton = document.createElement('button');
    shareButton.type = 'button';
    shareButton.className = 'share-button';
    shareButton.textContent = '📤 Share to Photos / Video Timeline';
    shareButton.addEventListener('click', () => {
      // Call directly from the tap handler to preserve iOS user activation.
      shareVideoFile(videoBlobOrFile, suggestedName);
    });
    actions.appendChild(shareButton);
  }

  item.appendChild(actions);
  resultsEl.appendChild(item);
}

// ===== Dynamic library loading =====
async function loadLibraries() {
  // JSZip — for .livp (ZIP) packages
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');
    JSZip = mod.default || mod;
    console.log('✅ JSZip loaded');
  } catch (err) {
    console.warn('⚠️ JSZip failed to load:', err);
  }

  // live-photo — optional library for combined HEIC/MOV containers
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/live-photo@latest/+esm');
    extractFromLivePhoto =
      mod.extractFromLivePhoto || (mod.default && mod.default.extractFromLivePhoto) || null;
    if (extractFromLivePhoto) {
      console.log('✅ live-photo loaded');
    }
  } catch (err) {
    console.warn('⚠️ live-photo library not available (binary scanner will be used):', err);
  }
}

// ===== Pure-JS embedded video scanner (ISO BMFF / MP4 / MOV) =====
// Finds an embedded video track inside a HEIC/HEIF/JPEG Motion Photo container.
function findEmbeddedVideo(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const len = bytes.length;

  function ascii(offset, count) {
    let s = '';
    for (let k = 0; k < count; k++) {
      s += String.fromCharCode(bytes[offset + k] || 0);
    }
    return s;
  }

  function readUint32BE(offset) {
    return (
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    );
  }

  // Brands that belong to still-image containers — never treat these as video.
  const IMAGE_BRANDS = new Set([
    'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs',
    'mif1', 'msf1', 'avif', 'avis',
  ]);

  // Brands that indicate an MP4/MOV video container.
  const VIDEO_BRANDS = new Set([
    'qt  ', 'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6',
    'mp41', 'mp42', 'mmp4', 'avc1', 'm4v ', '3gp4', '3gp5', '3gp6', '3g2a',
  ]);

  // Box types that legitimately follow an ftyp box in a video container.
  const NEXT_BOX_OK = new Set(['moov', 'mdat', 'free', 'wide', 'uuid', 'skip']);

  // Start after the image's own ftyp header (usually offset 4).
  let start = 16;
  if (len > 12 && ascii(4, 4) === 'ftyp') {
    const firstSize = readUint32BE(0);
    if (firstSize >= 8 && firstSize <= 128) start = firstSize;
  }

  for (let i = start; i < len - 16; i++) {
    // Look for ASCII "ftyp"
    if (
      bytes[i] === 0x66 &&     // f
      bytes[i + 1] === 0x74 && // t
      bytes[i + 2] === 0x79 && // y
      bytes[i + 3] === 0x70    // p
    ) {
      const boxStart = i - 4;
      if (boxStart < 0) continue;

      const boxSize = readUint32BE(boxStart);
      if (boxSize < 12 || boxSize > 256) continue;

      const brand = ascii(i + 4, 4);
      if (IMAGE_BRANDS.has(brand)) continue;
      if (!VIDEO_BRANDS.has(brand)) continue;

      // The box immediately after ftyp should be a valid video box.
      const next = boxStart + boxSize;
      if (next + 8 <= len) {
        const nextType = ascii(next + 4, 4);
        if (NEXT_BOX_OK.has(nextType)) {
          const isQuickTime = brand === 'qt  ';
          const mimeType = isQuickTime ? 'video/quicktime' : 'video/mp4';
          const extension = isQuickTime ? 'mov' : 'mp4';

          return {
            blob: new Blob([arrayBuffer.slice(boxStart)], { type: mimeType }),
            extension,
            mimeType,
          };
        }
      }
    }
  }

  return null;
}

// ===== Handle .livp (ZIP archive) =====
async function handleLivp(file) {
  if (!JSZip) {
    setStatus(
      `Cannot unpack ${file.name}: JSZip library failed to load. Try refreshing the page.`,
      'error'
    );
    return 0;
  }

  setStatus(`Unzipping ${file.name}…`);

  try {
    const zip = await JSZip.loadAsync(file);
    let count = 0;

    const videoEntries = [];
    zip.forEach((relativePath, entry) => {
      if (!entry.dir && /\.(mov|mp4)$/i.test(entry.name)) {
        videoEntries.push(entry);
      }
    });

    if (videoEntries.length === 0) {
      setStatus(`No video file found inside ${file.name}.`, 'warning');
      return 0;
    }

    for (const entry of videoEntries) {
      const blob = await entry.async('blob');
      const rawName = entry.name.split('/').pop();
      const isMov = /\.mov$/i.test(rawName);
      const typedBlob = new Blob([blob], {
        type: isMov ? 'video/quicktime' : 'video/mp4',
      });
      const base = file.name.replace(/\.[^.]+$/, '');
      const suggestedName = rawName || `${base}.mov`;

      addVideoResult(typedBlob, `Video from ${file.name}`, suggestedName);
      count++;
    }

    return count;
  } catch (err) {
    console.error(err);
    setStatus(`Error unzipping ${file.name}: ${err.message}`, 'error');
    return 0;
  }
}

// ===== Extract embedded video from a single HEIC/HEIF/JPEG =====
async function handleEmbeddedStill(file) {
  setStatus(`Scanning ${file.name} for embedded video…`);

  // 1) Try live-photo library if available
  if (extractFromLivePhoto) {
    try {
      const result = await extractFromLivePhoto(file);
      if (result && result.videoBlob) {
        const base = file.name.replace(/\.[^.]+$/, '');
        addVideoResult(result.videoBlob, `Extracted video from ${file.name}`, `${base}.mp4`);
        return 1;
      }
    } catch (err) {
      console.warn('live-photo extraction failed, falling back to binary scan:', err);
    }
  }

  // 2) Pure-JS binary scan fallback
  try {
    const buffer = await file.arrayBuffer();
    const found = findEmbeddedVideo(buffer);
    if (found) {
      const base = file.name.replace(/\.[^.]+$/, '');
      addVideoResult(
        found.blob,
        `Extracted embedded video from ${file.name}`,
        `${base}.${found.extension}`
      );
      return 1;
    }
  } catch (err) {
    console.error('Binary scan error:', err);
  }

  return 0;
}

// ===== Basename normalization for pairing =====
function getBaseName(filename) {
  let base = filename.replace(/\.[^.]+$/, '');
  // Strip common iOS/Google Photos pair suffixes
  base = base.replace(/[._~-](photo|video|still|motion|cover|mp)$/i, '');
  return base.toLowerCase();
}

// ===== Recursively collect dropped files (supports folders) =====
async function collectDroppedFiles(dataTransfer) {
  const files = [];

  if (
    dataTransfer.items &&
    dataTransfer.items.length &&
    dataTransfer.items[0].webkitGetAsEntry
  ) {
    const entries = [];
    for (const item of dataTransfer.items) {
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }

    async function traverse(entry) {
      if (entry.isFile) {
        await new Promise((resolve) => {
          entry.file(
            (file) => {
              files.push(file);
              resolve();
            },
            () => resolve()
          );
        });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readAll = () =>
          new Promise((resolve) => {
            const batch = [];
            const readBatch = () => {
              reader.readEntries(
                (entries) => {
                  if (!entries.length) {
                    resolve(batch);
                  } else {
                    batch.push(...entries);
                    readBatch();
                  }
                },
                () => resolve(batch)
              );
            };
            readBatch();
          });

        const children = await readAll();
        for (const child of children) {
          await traverse(child);
        }
      }
    }

    for (const entry of entries) {
      await traverse(entry);
    }

    if (files.length) return files;
  }

  return Array.from(dataTransfer.files || []);
}

// ===== iOS instructions when no video is found in a still image =====
function showStillOnlyInstructions() {
  setStatus(
    'Still image only detected. On iPhone, Live Photos keep the video as a separate MOV file. ' +
      'To export it: In Photos → open the Live Photo → Share → “Save as Video” (or “Export Unmodified Originals” and upload both the HEIC/JPEG and MOV together). ' +
      'You can also upload a .livp package.',
    'warning'
  );
}

// ===== Main processing pipeline =====
async function processFiles(inputFiles) {
  clearResults();

  const files = Array.from(inputFiles || []).filter(Boolean);
  if (!files.length) {
    setStatus('No files selected.', 'info');
    return;
  }

  setStatus(`Processing ${files.length} file${files.length === 1 ? '' : 's'}…`);

  const livpFiles = [];
  const stillFiles = [];
  const videoFiles = [];
  const unsupportedFiles = [];

  for (const file of files) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.livp')) {
      livpFiles.push(file);
    } else if (/\.(heic|heif|jpg|jpeg)$/i.test(name)) {
      stillFiles.push(file);
    } else if (/\.(mov|mp4)$/i.test(name)) {
      videoFiles.push(file);
    } else {
      unsupportedFiles.push(file);
    }
  }

  let extractedCount = 0;
  let stillOnlyCount = 0;

  // 1) Process .livp packages
  for (const livp of livpFiles) {
    const count = await handleLivp(livp);
    extractedCount += count;
  }

  // 2) Group stills and standalone videos by normalized base name
  const groups = new Map();

  function addToGroup(file, kind) {
    const key = getBaseName(file.name);
    if (!groups.has(key)) {
      groups.set(key, { stills: [], videos: [] });
    }
    groups.get(key)[kind].push(file);
  }

  for (const still of stillFiles) addToGroup(still, 'stills');
  for (const video of videoFiles) addToGroup(video, 'videos');

  // 3) Process each group
  for (const [, group] of groups) {
    const { stills, videos } = group;

    // Case A: paired still + video (e.g. IMG_1234.HEIC + IMG_1234.MOV)
    if (stills.length > 0 && videos.length > 0) {
      const pairCount = Math.min(stills.length, videos.length);

      for (let i = 0; i < pairCount; i++) {
        const stillFile = stills[i];
        const videoFile = videos[i];
        const base = stillFile.name.replace(/\.[^.]+$/, '');
        const ext = videoFile.name.match(/\.[^.]+$/)?.[0] || '.mov';

        setStatus(`Pairing Live Photo: ${stillFile.name} + ${videoFile.name}…`);
        addVideoResult(
          videoFile,
          `Video from paired Live Photo (${stillFile.name} + ${videoFile.name})`,
          `${base}${ext}`
        );
        extractedCount++;
      }

      // Leftover standalone videos in the same group
      for (let i = pairCount; i < videos.length; i++) {
        addVideoResult(videos[i], `Video: ${videos[i].name}`, videos[i].name);
        extractedCount++;
      }

      // Leftover stills: attempt embedded extraction
      for (let i = pairCount; i < stills.length; i++) {
        const count = await handleEmbeddedStill(stills[i]);
        extractedCount += count;
        if (count === 0) stillOnlyCount++;
      }
      continue;
    }

    // Case B: standalone videos
    if (videos.length > 0) {
      for (const videoFile of videos) {
        addVideoResult(videoFile, `Video: ${videoFile.name}`, videoFile.name);
        extractedCount++;
      }
      continue;
    }

    // Case C: stills only — try embedded track, otherwise explain iOS limitation
    if (stills.length > 0) {
      let foundInGroup = 0;
      for (const stillFile of stills) {
        const count = await handleEmbeddedStill(stillFile);
        foundInGroup += count;
        extractedCount += count;
      }
      if (foundInGroup === 0) {
        stillOnlyCount += stills.length;
      }
    }
  }

  // 4) Unsupported files only
  if (unsupportedFiles.length > 0 && extractedCount === 0 && stillOnlyCount === 0) {
    setStatus(
      `Unsupported file type: ${unsupportedFiles.map((f) => f.name).join(', ')}`,
      'warning'
    );
    return;
  }

  // 5) Final summary
  if (extractedCount > 0 && stillOnlyCount === 0) {
    setStatus(
      `✅ Done — extracted ${extractedCount} video${extractedCount === 1 ? '' : 's'} below. Use Share to send to Photos or a video editor.`,
      'success'
    );
  } else if (extractedCount > 0 && stillOnlyCount > 0) {
    setStatus(
      `✅ Extracted ${extractedCount} video${extractedCount === 1 ? '' : 's'}. ` +
        `${stillOnlyCount} still image${stillOnlyCount === 1 ? '' : 's'} had no embedded video — ` +
        `use Share → “Save as Video” or “Export Unmodified Originals” on iPhone.`,
      'success'
    );
  } else if (stillOnlyCount > 0) {
    showStillOnlyInstructions();
  } else {
    setStatus('No video could be extracted from the provided files.', 'warning');
  }
}

// ===== Event listeners =====
if (fileInput) {
  fileInput.addEventListener('change', (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length) {
      processFiles(files);
    }
    fileInput.value = '';
  });
}

if (dropZone) {
  ['dragenter', 'dragover'].forEach((evt) => {
    dropZone.addEventListener(evt, (event) => {
      event.preventDefault();
      event.stopPropagation();
      dropZone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    dropZone.addEventListener(evt, (event) => {
      event.preventDefault();
      event.stopPropagation();
      dropZone.classList.remove('dragover');
    });
  });

  dropZone.addEventListener('drop', async (event) => {
    const files = await collectDroppedFiles(event.dataTransfer);
    if (files.length) {
      processFiles(files);
    }
  });
}

// ===== Bootstrap =====
(async function init() {
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('sw.js');
      console.log('✅ Service worker registered');
    } catch (err) {
      console.warn('⚠️ Service worker registration failed:', err);
    }
  }

  await loadLibraries();

  setStatus(
    'Ready. Choose or drop Live Photo files (.livp, HEIC+MOV, or MOV/MP4).',
    'info'
  );
})();