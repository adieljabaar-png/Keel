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

installBtn.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  installBtn.hidden = true;
});

// ===== Status helper =====
function setStatus(message, type = 'info') {
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;
}

// ===== Load libraries dynamically =====
async function loadLibraries() {
  // live-photo — provides extractFromLivePhoto for HEIC/MOV combined containers
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/live-photo@latest/+esm');
    extractFromLivePhoto = mod.extractFromLivePhoto;
    console.log('✅ live-photo loaded');
  } catch (err) {
    console.warn('⚠️ live-photo failed to load:', err);
  }

  // JSZip — for .livp (ZIP) packages
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');
    JSZip = mod.default;
    console.log('✅ JSZip loaded');
  } catch (err) {
    console.warn('⚠️ JSZip failed to load:', err);
  }

  if (!extractFromLivePhoto) {
    setStatus(
      'Warning: the HEIC extraction library could not be loaded. You can still extract video from .livp packages or paired HEIC+MOV files.',
      'warning'
    );
  }
}

// ===== Create a download link for a Blob/File =====
function createDownloadLink(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.textContent = `⬇️ Download ${filename}`;
  a.className = 'download-button';

  a.addEventListener('click', () => {
    // Revoke the URL after the download starts.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return a;
}

// ===== Add a video result to the DOM =====
function addVideoResult(videoBlobOrFile, label, suggestedName = 'video.mp4') {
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
  video.className = 'video-preview';
  item.appendChild(video);

  const downloadLink = createDownloadLink(videoBlobOrFile, suggestedName);
  item.appendChild(downloadLink);

  resultsEl.appendChild(item);
}

// ===== Handle .livp (ZIP) =====
async function handleLivp(file) {
  if (!JSZip) {
    setStatus('JSZip is not available; cannot process .livp files.', 'error');
    return false;
  }

  setStatus(`Unzipping ${file.name}…`);

  try {
    const zip = await JSZip.loadAsync(file);

    const videoEntries = [];
    zip.forEach((relativePath, entry) => {
      if (!entry.dir && /\.(mov|mp4)$/i.test(entry.name)) {
        videoEntries.push(entry);
      }
    });

    if (videoEntries.length === 0) {
      setStatus(`No video file found inside ${file.name}.`, 'warning');
      return false;
    }

    for (const entry of videoEntries) {
      const blob = await entry.async('blob');
      const filename = entry.name.split('/').pop();
      addVideoResult(blob, `Video from ${file.name}`, filename);
    }

    return true;
  } catch (err) {
    console.error(err);
    setStatus(`Error unzipping ${file.name}: ${err.message}`, 'error');
    return false;
  }
}

// ===== Handle paired HEIC + MOV =====
function handlePair(heicFile, movFile) {
  // The video file is already a standalone MOV/MP4 — just offer it.
  addVideoResult(movFile, `Video from ${heicFile.name.replace(/\.[^.]+$/, '')}`, movFile.name);
  return true;
}

// ===== Handle a single HEIC/HEIF (embedded video track) =====
async function handleEmbeddedHeic(file) {
  if (!extractFromLivePhoto) {
    setStatus('HEIC extraction library is not loaded; cannot extract embedded video.', 'warning');
    return false;
  }

  setStatus(`Extracting video from ${file.name}…`);

  try {
    const result = await extractFromLivePhoto(file);

    if (result && result.videoBlob) {
      addVideoResult(result.videoBlob, `Extracted video from ${file.name}`, 'extracted-video.mp4');
      return true;
    }

    setStatus(`No embedded video track found in ${file.name}.`, 'warning');
    return false;
  } catch (err) {
    console.error(err);
    setStatus(`Error extracting video from ${file.name}: ${err.message}`, 'error');
    return false;
  }
}

// ===== Main processing pipeline =====
async function processFiles(files) {
  resultsEl.innerHTML = '';
  setStatus('Processing files…');

  // Group by basename (without extension) so HEIC and MOV pair together.
  const groups = new Map();

  for (const file of files) {
    const baseName = file.name.replace(/\.[^.]+$/, '');
    if (!groups.has(baseName)) {
      groups.set(baseName, []);
    }
    groups.get(baseName).push(file);
  }

  let anySuccess = false;

  for (const [baseName, group] of groups) {
    // 1) .livp package
    const livpFile = group.find((f) => f.name.toLowerCase().endsWith('.livp'));
    if (livpFile) {
      const ok = await handleLivp(livpFile);
      anySuccess = anySuccess || ok;
      continue;
    }

    // 2) Paired HEIC + MOV/MP4
    const heicFile = group.find((f) => /\.(heic|heif)$/i.test(f.name));
    const movFile = group.find((f) => /\.(mov|mp4)$/i.test(f.name));

    if (heicFile && movFile) {
      const ok = handlePair(heicFile, movFile);
      anySuccess = anySuccess || ok;
      continue;
    }

    // 3) Single HEIC/HEIF — attempt embedded extraction
    if (heicFile) {
      const ok = await handleEmbeddedHeic(heicFile);
      anySuccess = anySuccess || ok;
      continue;
    }

    // Unsupported single file
    if (group.length === 1) {
      const f = group[0];
      if (!/\.(heic|heif|livp|mov|mp4)$/i.test(f.name)) {
        setStatus(`Unsupported file type: ${f.name}`, 'warning');
      }
    }
  }

  if (anySuccess) {
    setStatus('✅ Done — video(s) extracted below.', 'success');
  } else if (groups.size > 0) {
    setStatus('No video could be extracted from the provided files.', 'warning');
  }
}

// ===== Event listeners =====
fileInput.addEventListener('change', (event) => {
  const files = Array.from(event.target.files);
  if (files.length) {
    processFiles(files);
  }
  // Reset so the same files can be selected again if needed.
  fileInput.value = '';
});

dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('dragover');
});

dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('dragover');

  const files = Array.from(event.dataTransfer.files);
  if (files.length) {
    processFiles(files);
  }
});

// ===== Bootstrap =====
(async function init() {
  // Register the service worker early so it can cache assets.
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('sw.js');
      console.log('✅ Service worker registered');
    } catch (err) {
      console.warn('⚠️ Service worker registration failed:', err);
    }
  }

  // Load the extraction libraries.
  await loadLibraries();

  // Handle the case where the app is launched with files already selected
  // (e.g., via share_target in the future).
  const params = new URLSearchParams(location.search);
  if (params.has('files')) {
    setStatus('Ready. Choose or drop Live Photo files.', 'info');
  }
})();