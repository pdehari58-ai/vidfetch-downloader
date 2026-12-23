const HISTORY_KEY = 'vidfetch_history_v1';
const API_BASE =
  window.location.protocol === 'file:' || window.location.origin === 'null'
    ? 'http://localhost:3000'
    : '';

const PLATFORM_PATTERNS = [
  { id: 'instagram', name: 'Instagram', hosts: ['instagram.com', 'instagr.am'], hint: 'Example: https://www.instagram.com/reel/...' },
  { id: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com'], hint: 'Example: https://www.facebook.com/watch/?v=... or https://fb.watch/...' },
  { id: 'twitter', name: 'X (Twitter)', hosts: ['twitter.com', 'x.com', 't.co'], hint: 'Example: https://x.com/username/status/...' },
  { id: 'pinterest', name: 'Pinterest', hosts: ['pinterest.com', 'pin.it'], hint: 'Example: https://www.pinterest.com/pin/...' },
  { id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be'], hint: 'Example: https://www.youtube.com/watch?v=... or https://youtu.be/...' },
  { id: 'tiktok', name: 'TikTok', hosts: ['tiktok.com', 'vm.tiktok.com'], hint: 'Example: https://www.tiktok.com/@user/video/...' },
  { id: 'other', name: '+1000 Sites', hosts: [], hint: 'Supports Reddit, Vimeo, Twitch clips, LinkedIn, Threads, Dailymotion, and 1000+ more.' },
];

const els = {
  installAppBtn: document.getElementById('installAppBtn'),
  engineStatus: document.getElementById('engineStatus'),
  platformPills: document.getElementById('platformPills'),
  fetchForm: document.getElementById('fetchForm'),
  urlInput: document.getElementById('urlInput'),
  detectedBadge: document.getElementById('detectedBadge'),
  clearBtn: document.getElementById('clearBtn'),
  pasteBtn: document.getElementById('pasteBtn'),
  fetchBtn: document.getElementById('fetchBtn'),
  platformHint: document.getElementById('platformHint'),
  alertBox: document.getElementById('alertBox'),
  progressCard: document.getElementById('progressCard'),
  progressBadge: document.getElementById('progressBadge'),
  progressTitle: document.getElementById('progressTitle'),
  progressFill: document.getElementById('progressFill'),
  progressMsg: document.getElementById('progressMsg'),
  progressStats: document.getElementById('progressStats'),
  cancelJobBtn: document.getElementById('cancelJobBtn'),
  manualSaveLink: document.getElementById('manualSaveLink'),
  resultCard: document.getElementById('resultCard'),
  videoThumb: document.getElementById('videoThumb'),
  thumbFallback: document.getElementById('thumbFallback'),
  videoDuration: document.getElementById('videoDuration'),
  videoPlatform: document.getElementById('videoPlatform'),
  videoUploader: document.getElementById('videoUploader'),
  videoTitle: document.getElementById('videoTitle'),
  presetsGrid: document.getElementById('presetsGrid'),
  toggleFormatsBtn: document.getElementById('toggleFormatsBtn'),
  formatsListWrap: document.getElementById('formatsListWrap'),
  formatsList: document.getElementById('formatsList'),
  historySection: document.getElementById('historySection'),
  historyList: document.getElementById('historyList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  toast: document.getElementById('toast'),
};

let currentVideo = null;
let activeJobId = null;
let activeEventSource = null;
let toastTimer = null;
let deferredInstallPrompt = null;

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2800);
}

function showAlert(msg) {
  if (!msg) {
    els.alertBox.classList.add('hidden');
    els.alertBox.textContent = '';
    return;
  }
  els.alertBox.textContent = msg;
  els.alertBox.classList.remove('hidden');
}

function detectPlatformFromInput(value) {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase().replace(/^www\./, '');
    for (const p of PLATFORM_PATTERNS) {
      if (p.hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
        return p;
      }
    }
    return PLATFORM_PATTERNS.find((p) => p.id === 'other');
  } catch {
    return null;
  }
}

function updatePlatformHighlight() {
  const val = els.urlInput.value;
  els.clearBtn.classList.toggle('hidden', !val);

  const detected = detectPlatformFromInput(val);
  els.platformPills.querySelectorAll('.platform-pill').forEach((btn) => {
    btn.classList.toggle('active', Boolean(detected && btn.dataset.platform === detected.id));
  });

  if (detected) {
    els.detectedBadge.textContent = detected.name;
    els.detectedBadge.classList.remove('hidden');
  } else {
    els.detectedBadge.classList.add('hidden');
  }
}

function setFetchingState(loading) {
  els.fetchBtn.disabled = loading;
  els.fetchBtn.querySelector('.btn-label').textContent = loading ? 'Fetching…' : 'Fetch Video';
  els.fetchBtn.querySelector('.spinner').classList.toggle('hidden', !loading);
}

async function checkHealth() {
  const textEl = els.engineStatus.querySelector('.status-text');
  try {
    const res = await fetch(`${API_BASE}/api/health`);
    const data = await res.json();
    els.engineStatus.classList.remove('status-checking', 'status-ok', 'status-error');
    if (data.ok) {
      els.engineStatus.classList.add('status-ok');
      textEl.textContent = `yt-dlp ${data.ytdlpVersion} ready`;
    } else {
      els.engineStatus.classList.add('status-error');
      textEl.textContent = 'Engine missing dependency';
    }
  } catch {
    els.engineStatus.classList.remove('status-checking', 'status-ok');
    els.engineStatus.classList.add('status-error');
    textEl.textContent = 'Server offline';
  }
}

function renderVideoResult(info) {
  currentVideo = info;
  els.resultCard.classList.remove('hidden');
  els.videoPlatform.textContent = info.platform?.name || 'Video';
  els.videoUploader.textContent = info.uploader ? `by ${info.uploader}` : '';
  els.videoTitle.textContent = info.title;

  if (info.durationText) {
    els.videoDuration.textContent = info.durationText;
    els.videoDuration.classList.remove('hidden');
  } else {
    els.videoDuration.classList.add('hidden');
  }

  els.thumbFallback.classList.add('hidden');
  els.videoThumb.classList.remove('hidden');
  if (info.thumbnail) {
    els.videoThumb.src = `${API_BASE}/api/thumbnail?url=${encodeURIComponent(info.thumbnail)}`;
  } else {
    els.videoThumb.classList.add('hidden');
    els.thumbFallback.classList.remove('hidden');
  }

  // Presets
  els.presetsGrid.innerHTML = '';
  for (const preset of info.presets || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-btn';
    btn.innerHTML = `
      <span class="preset-main">
        <span class="preset-label">${escapeHtml(preset.label)}</span>
        <span class="preset-sub">${escapeHtml(preset.sublabel)}</span>
      </span>
      <span class="preset-badge">${escapeHtml(preset.badge)}</span>
    `;
    btn.addEventListener('click', () => startDownload({ preset: preset.id, label: preset.label }));
    els.presetsGrid.appendChild(btn);
  }

  // Raw formats
  els.formatsList.innerHTML = '';
  for (const fmt of info.formats || []) {
    const row = document.createElement('div');
    row.className = 'format-row';
    const typeTag = fmt.hasVideo && fmt.hasAudio ? 'Video+Audio' : fmt.hasVideo ? 'Video (+Auto Audio)' : 'Audio Only';
    row.innerHTML = `
      <div class="format-info">
        <span class="format-ext">${escapeHtml(fmt.ext)}</span>
        <strong>${escapeHtml(fmt.resolution)}</strong>
        <span style="color: var(--muted)">${escapeHtml(typeTag)} · ${escapeHtml(fmt.sizeText)}</span>
      </div>
      <button type="button" class="format-dl-btn">Download</button>
    `;
    row.querySelector('.format-dl-btn').addEventListener('click', () =>
      startDownload({
        formatId: fmt.formatId,
        hasVideo: fmt.hasVideo,
        label: `${fmt.resolution} (${fmt.ext.toUpperCase()})`,
      })
    );
    els.formatsList.appendChild(row);
  }

  els.formatsListWrap.classList.add('hidden');
  els.toggleFormatsBtn.setAttribute('aria-expanded', 'false');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function triggerFileSave(url, fileName) {
  const link = document.createElement('a');
  link.href = url;
  if (fileName) link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function closeEventStream() {
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
}

async function startDownload({ preset = '', formatId = '', hasVideo = true, label = 'Video' }) {
  if (!currentVideo) return;
  showAlert('');
  closeEventStream();

  els.progressCard.classList.remove('hidden');
  els.manualSaveLink.classList.add('hidden');
  els.cancelJobBtn.classList.remove('hidden');
  els.progressBadge.textContent = 'Starting';
  els.progressTitle.textContent = `${currentVideo.title} — ${label}`;
  els.progressFill.style.width = '4%';
  els.progressMsg.textContent = 'Connecting to yt-dlp…';
  els.progressStats.textContent = '0%';
  els.progressCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const res = await fetch(`${API_BASE}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: currentVideo.webpageUrl,
        preset,
        formatId,
        hasVideo,
        title: currentVideo.title,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to start download.');
    }

    activeJobId = data.jobId;
    const es = new EventSource(`${API_BASE}/api/jobs/${activeJobId}/events`);
    activeEventSource = es;

    es.onmessage = (event) => {
      const state = JSON.parse(event.data);
      els.progressFill.style.width = `${state.progress || 0}%`;
      els.progressMsg.textContent = state.message || '';
      els.progressStats.textContent = state.eta ? `${state.progress}% · ETA ${state.eta}` : `${state.progress}%`;

      if (state.status === 'downloading') {
        els.progressBadge.textContent = 'Downloading';
      } else if (state.status === 'processing') {
        els.progressBadge.textContent = 'Processing';
      } else if (state.status === 'ready') {
        els.progressBadge.textContent = 'Ready';
        els.cancelJobBtn.classList.add('hidden');
        const fileUrl = `${API_BASE}/api/jobs/${state.id}/file`;
        els.manualSaveLink.href = fileUrl;
        els.manualSaveLink.download = state.fileName || 'video.mp4';
        els.manualSaveLink.classList.remove('hidden');
        showToast('Download ready! Saving file…');
        triggerFileSave(fileUrl, state.fileName);
        closeEventStream();
      } else if (state.status === 'error') {
        els.progressBadge.textContent = 'Failed';
        els.cancelJobBtn.classList.add('hidden');
        showAlert(state.error || 'Download failed.');
        closeEventStream();
      } else if (state.status === 'cancelled') {
        els.progressCard.classList.add('hidden');
        closeEventStream();
      }
    };

    es.onerror = () => {
      closeEventStream();
    };
  } catch (err) {
    els.progressCard.classList.add('hidden');
    showAlert(err.message || 'Could not start download.');
  }
}

async function fetchInfo(url) {
  showAlert('');
  setFetchingState(true);

  try {
    const res = await fetch(`${API_BASE}/api/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not fetch video details.');
    }
    renderVideoResult(data);
    saveToHistory({
      url: data.webpageUrl,
      title: data.title,
      platform: data.platform?.name || 'Video',
    });
  } catch (err) {
    showAlert(err.message || 'Failed to extract video info.');
  } finally {
    setFetchingState(false);
  }
}

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveToHistory(entry) {
  const list = loadHistory().filter((item) => item.url !== entry.url);
  list.unshift({ ...entry, savedAt: Date.now() });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 8)));
  renderHistory();
}

function renderHistory() {
  const list = loadHistory();
  els.historySection.classList.toggle('hidden', list.length === 0);
  els.historyList.innerHTML = '';

  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'history-item';
    row.innerHTML = `
      <div class="history-text">
        <span class="history-title">${escapeHtml(item.title)}</span>
        <span class="history-sub">${escapeHtml(item.platform)} · ${escapeHtml(item.url)}</span>
      </div>
      <button type="button" class="ghost-btn">Load</button>
    `;
    row.querySelector('button').addEventListener('click', () => {
      els.urlInput.value = item.url;
      updatePlatformHighlight();
      fetchInfo(item.url);
    });
    els.historyList.appendChild(row);
  }
}

// Event Listeners
els.urlInput.addEventListener('input', updatePlatformHighlight);

els.clearBtn.addEventListener('click', () => {
  els.urlInput.value = '';
  updatePlatformHighlight();
  showAlert('');
  els.urlInput.focus();
});

els.pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      els.urlInput.value = text.trim();
      updatePlatformHighlight();
      showToast('Link pasted!');
    } else {
      showToast('Clipboard is empty.');
    }
  } catch {
    showToast('Clipboard permission blocked — paste manually.');
    els.urlInput.focus();
  }
});

els.platformPills.addEventListener('click', (e) => {
  const btn = e.target.closest('.platform-pill');
  if (!btn) return;
  const info = PLATFORM_PATTERNS.find((p) => p.id === btn.dataset.platform);
  if (info) {
    els.platformHint.textContent = info.hint;
    els.urlInput.focus();
  }
});

els.fetchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const url = els.urlInput.value.trim();
  if (!url) {
    showAlert('Please paste a video link first.');
    els.urlInput.focus();
    return;
  }
  fetchInfo(url);
});

els.toggleFormatsBtn.addEventListener('click', () => {
  const expanded = els.toggleFormatsBtn.getAttribute('aria-expanded') === 'true';
  els.toggleFormatsBtn.setAttribute('aria-expanded', String(!expanded));
  els.formatsListWrap.classList.toggle('hidden', expanded);
});

els.videoThumb.addEventListener('error', () => {
  els.videoThumb.classList.add('hidden');
  els.thumbFallback.classList.remove('hidden');
});

els.cancelJobBtn.addEventListener('click', async () => {
  if (!activeJobId) return;
  await fetch(`${API_BASE}/api/jobs/${activeJobId}`, { method: 'DELETE' }).catch(() => {});
  closeEventStream();
  els.progressCard.classList.add('hidden');
  showToast('Download cancelled.');
});

els.clearHistoryBtn.addEventListener('click', () => {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
});

// PWA Service Worker & Install Prompt
if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

if (!isStandalone && window.location.protocol.startsWith('http')) {
  els.installAppBtn.classList.remove('hidden');
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  els.installAppBtn.classList.remove('hidden');
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  els.installAppBtn.classList.add('hidden');
  showToast('VidFetch app installed!');
});

els.installAppBtn.addEventListener('click', async () => {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      els.installAppBtn.classList.add('hidden');
    }
    deferredInstallPrompt = null;
  } else {
    showToast('Chrome menu (⋮) → "Add to Home screen" / "Install app" par tap karein.');
  }
});

// Handle Android Share Target (?url=... or ?text=...)
const searchParams = new URLSearchParams(window.location.search);
const sharedRaw = searchParams.get('url') || searchParams.get('text') || '';
const sharedMatch = sharedRaw.match(/https?:\/\/[^\s]+/i);
if (sharedMatch) {
  els.urlInput.value = sharedMatch[0];
  updatePlatformHighlight();
  fetchInfo(sharedMatch[0]);
}

checkHealth();
renderHistory();
updatePlatformHighlight();
