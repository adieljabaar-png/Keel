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
  installBtn.hidden = false;
});

if (installBtn) {
  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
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

  const downloadLink = createDownloadLink(videoBlobOrFile, suggestedName);
  item.appendChild(downloadLink);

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
    extractFromLivePhoto = mod.extractFromLivePhoto || mod.default?.extractFromLivePhoto || null;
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

  // Helper to check ASCII bytes at an offset
  function matchesAscii(offset, str) {
    if (offset < 0 || offset + str.length > len) return false;
    for (let i = 0; i < str.length; i++) {
      if (bytes[offset + i] !== str.charCodeAt(i)) return false;
    }
    return true;
  }

  // Helper to read 32-bit big-endian unsigned int
  function readUint32BE(offset) {
    return (
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    );
  }

  // Start scanning after the image's own initial ftyp header (typically offset 4..32)
  const startOffset = 16;

  for (let i = startOffset; i < len - 12; i++) {
    // Look for "ftyp" ASCII
    if (
      bytes[i] === 0x66 && // f
      bytes[i + 1] === 0x74 && // t
      bytes[i + 2] === 0x79 && // y
      bytes[i + 3] === 0x70    // p
    ) {
      const boxStart = i - 4;
      if (boxStart < 0) continue;

      const boxSize = readUint32BE(boxStart);
      if (boxSize < 12 || boxSize > 128) continue;

      // Check major brand (4 bytes after ftyp)
      const brandOffset = i + 4;
      const brand =
        String.fromCharCode(
          bytes[brandOffset] || 0,
          bytes[brandOffset + 1] || 0,
          bytes[brandOffset + 2] || 0,
          bytes[brandOffset + 3] || 0
        );

      // Look ahead within a reasonable window for "moov" or "mdat" boxes
      const lookAheadLimit = Math.min(len - 4, i + 1024 * 1024);
      let hasMoovOrMdat = false;

      for (let j = i + 4; j < lookAheadLimit; j++) {
        if (
          (bytes[j] === 0x6d && bytes[j + 1] === 0x6f && bytes[j + 2] === 0x6f && bytes[j + 3] === 0x76) || // moov
          (bytes[j] === 0x6d && bytes[j + 1] === 0x64 && bytes[j + 2] === 0x61 && bytes[j + 3] === 0x74)    // mdat
        ) {
          hasMoovOrMdat = true;
          break;
        }
      }

      if (!hasMoovOrMdat) continue;

      // Determine MIME type / extension from brand
      const isQuickTime =
        brand === 'qt  ' ||
        brand.startsWith('qt');
      const mimeType = isQuickTime ? 'video/quicktime' : 'video/mp4';
      const extension = isQuickTime ? 'mov' : 'mp4';

      const videoSlice = arrayBuffer.slice(boxStart);
      return {
        blob: new Blob([videoSlice], { type: mimeType }),
        extension,
        mimeType,
      };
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

// ===== Baseline name normalization for pairing =====
function getBaseName(filename) {
  let base = filename.replace(/\.[^.]+$/, '');
  // Strip common iOS Live Photo pair suffixes
  base = base.replace(/[._~-](photo|video|still|motion|cover)$/i, '');
  return base.toLowerCase();
}

// ===== Recursively collect dropped files (supports folders) =====
async function collectDroppedFiles(dataTransfer) {
  const files = [];

  if (dataTransfer.items && dataTransfer.items.length && dataTransfer.items[0].webkitGetAsEntry) {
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

// ===== Show iOS instructions when no video is found in a still image =====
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
      groups.set(key, { stills: [], videos: [], used: false });
    }
    groups.get(key)[kind].push(file);
  }

  for (const still of stillFiles) addToGroup(still, 'stills');
  for (const video of videoFiles) addToGroup(video, 'videos');

  // 3) Process each group
  for (const [, group] of groups) {
    const { stills, videos } = group;

    // Pair still + video (e.g. IMG_1234.HEIC + IMG_1234.MOV)
    if (stills.length > 0 && videos.length > 0) {
      setStatus(`Pairing Live Photo: ${stills[0].name} + ${videos[0].name}…`);

      for (let i = 0; i < videos.length; i++) {
        const videoFile = videos[i];
        const stillFile = stills[i] || stills[0];
        const base = stillFile.name.replace(/\.[^.]+$/, '');
        const ext = videoFile.name.match(/\.[^.]+$/)?.[0] || '.mov';
        const suggestedName = `${base}${ext}`;

        addVideoResult(
          videoFile,
          `Video from paired Live Photo (${stillFile.name} + ${videoFile.name})`,
          suggestedName
        );
        extractedCount++;
      }
      continue;
    }

    // Standalone video files (e.g. exported via "Save as Video")
    if (videos.length > 0) {
      for (const videoFile of videos) {
        addVideoResult(videoFile, `Video: ${videoFile.name}`, videoFile.name);
        extractedCount++;
      }
      continue;
    }

    // Still images only — attempt embedded extraction, otherwise explain iOS limitation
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

  // 4) Report unsupported files
  if (unsupportedFiles.length > 0 && extractedCount === 0 && stillOnlyCount === 0) {
    setStatus(
      `Unsupported file type: ${unsupportedFiles.map((f) => f.name).join(', ')}`,
      'warning'
    );
    return;
  }

  // 5) Final status summary
  if (extractedCount > 0 && stillOnlyCount === 0) {
    setStatus(
      `✅ Done — extracted ${extractedCount} video${extractedCount === 1 ? '' : 's'} below.`,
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
  // Register service worker
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('sw.js');
      console.log('✅ Service worker registered');
    } catch (err) {
      console.warn('⚠️ Service worker registration failed:', err);
    }
  }

  // Load extraction libraries
  await loadLibraries();

  setStatus('Ready. Choose or drop Live Photo files (.livp, HEIC+MOV, or MOV/MP4).', 'info');
})();