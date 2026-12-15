/**
 * Live Photo Video Extractor
 * --------------------------
 * Handles:
 *   • .livp (ZIP) containers → unzip, find MOV/MP4
 *   • Paired image + MOV files → pick the video
 *   • Single MOV/MP4 → direct save
 */

const fileInput = document.getElementById('fileInput');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const previewEl = document.getElementById('preview');
const saveBtn = document.getElementById('saveBtn');
const resetBtn = document.getElementById('resetBtn');

let currentVideoBlob = null;
let currentVideoName = 'video.mov';

// ---------- UI helpers ----------
function showStatus(msg, type = 'info') {
  statusEl.textContent = msg;
  statusEl.className = `status show ${type}`;
}

function hideStatus() {
  statusEl.className = 'status';
}

function resetUI() {
  resultEl.classList.add('hidden');
  hideStatus();
  fileInput.value = '';
  if (previewEl.src) {
    URL.revokeObjectURL(previewEl.src);
    previewEl.src = '';
  }
  currentVideoBlob = null;
}

// ---------- Main handler ----------
fileInput.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files);
  if (!files.length) return;

  hideStatus();
  resultEl.classList.add('hidden');

  try {
    const { blob, name } = await extractVideo(files);
    if (!blob) {
      showStatus('Could not find a video in the selected files.', 'error');
      return;
    }

    currentVideoBlob = blob;
    currentVideoName = name;
    previewEl.src = URL.createObjectURL(blob);
    resultEl.classList.remove('hidden');
    showStatus('Video extracted successfully!', 'success');
  } catch (err) {
    console.error(err);
    showStatus(`Error: ${err.message}`, 'error');
  }
});

// ---------- Extraction pipeline ----------
async function extractVideo(files) {
  // 1. If a single .livp file → unzip
  if (files.length === 1 && files[0].name.toLowerCase().endsWith('.livp')) {
    return await extractFromLivp(files[0]);
  }

  // 2. If multiple files → find the video file
  if (files.length > 1) {
    const videoFile = files.find((f) =>
      /\.(mov|mp4)$/i.test(f.name)
    );
    if (!videoFile) {
      throw new Error('No .mov or .mp4 file found in the selection.');
    }
    return { blob: videoFile, name: videoFile.name };
  }

  // 3. Single file: maybe it's already a video?
  const single = files[0];
  if (/\.(mov|mp4)$/i.test(single.name)) {
    return { blob: single, name: single.name };
  }

  // 4. Single image → we cannot reliably extract an embedded video from an iPhone HEIC/JPG
  throw new Error(
    'A single image file was selected. Please choose a .livp file or the paired image + MOV.'
  );
}

// ---------- .livp (ZIP) extraction ----------
async function extractFromLivp(file) {
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files);

  // Look for a video entry
  const videoEntry = entries.find((entry) =>
    /\.(mov|mp4)$/i.test(entry.name)
  );

  if (!videoEntry) {
    throw new Error('No .mov or .mp4 found inside the .livp archive.');
  }

  const blob = await videoEntry.async('blob');
  return { blob, name: videoEntry.name };
}

// ---------- Save ----------
saveBtn.addEventListener('click', () => {
  if (!currentVideoBlob) return;

  const url = URL.createObjectURL(currentVideoBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = currentVideoName;
  document.body.appendChild(a);
  a.click();
  a.remove();

  // Clean up after a short delay
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

resetBtn.addEventListener('click', resetUI);

// Clean up on page unload
window.addEventListener('beforeunload', () => {
  if (previewEl.src) URL.revokeObjectURL(previewEl.src);
});