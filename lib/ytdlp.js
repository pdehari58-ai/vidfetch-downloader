import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const JOB_TTL_MS = 10 * 60 * 1000;
const MAX_BUFFER = 20 * 1024 * 1024; // 20 MB for yt-dlp JSON metadata

const PLATFORM_RULES = [
  { id: 'instagram', name: 'Instagram', hosts: ['instagram.com', 'instagr.am'] },
  { id: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com', 'm.facebook.com'] },
  { id: 'twitter', name: 'X (Twitter)', hosts: ['twitter.com', 'x.com', 't.co', 'mobile.twitter.com'] },
  { id: 'pinterest', name: 'Pinterest', hosts: ['pinterest.com', 'pin.it', 'in.pinterest.com'] },
  { id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be', 'music.youtube.com', 'm.youtube.com'] },
  { id: 'tiktok', name: 'TikTok', hosts: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'] },
];

/** @type {Map<string, object>} */
const jobs = new Map();

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback, or reserved range.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIp(ip) {
  const clean = ip.replace(/^::ffff:/i, '').toLowerCase();
  if (!net.isIP(clean)) return false;

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  return (
    clean === '::1' ||
    clean === '::' ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean.startsWith('fe80')
  );
}

/**
 * Validates that a user-supplied URL is a public http/https URL and not targeting local/private networks.
 * @param {string} rawUrl
 * @returns {Promise<URL>}
 */
export async function validatePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Please provide a valid video URL.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format. Include https:// or http://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs are supported.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Local or internal URLs are not allowed.');
  }

  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error('Private IP addresses are not allowed.');
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (records.some((rec) => isPrivateIp(rec.address))) {
      throw new Error('URL resolves to a private network address.');
    }
  } catch (err) {
    if (err.message.includes('private network')) throw err;
    // Allow yt-dlp to report specific network/DNS resolution errors if lookup fails transiently
  }

  return parsed;
}

/**
 * Detects the social media platform from a URL hostname.
 * @param {string} rawUrl
 * @returns {{ id: string, name: string }}
 */
export function detectPlatform(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    for (const rule of PLATFORM_RULES) {
      if (rule.hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
        return { id: rule.id, name: rule.name };
      }
    }
  } catch {
    // Fall through to generic
  }
  return { id: 'other', name: 'Supported Site' };
}

/**
 * Formats byte count into human-readable units.
 * @param {number | null | undefined} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return 'Unknown size';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

/**
 * Formats seconds into HH:MM:SS or MM:SS.
 * @param {number | null | undefined} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Checks whether yt-dlp and ffmpeg binaries are installed and runnable.
 * @returns {Promise<{ ok: boolean, ytdlpVersion: string | null, ffmpegAvailable: boolean }>}
 */
export async function checkDependencies() {
  let ytdlpVersion = null;
  let ffmpegAvailable = false;

  try {
    const { stdout } = await execFileAsync('yt-dlp', ['--version'], { timeout: 5000 });
    ytdlpVersion = stdout.trim();
  } catch {
    ytdlpVersion = null;
  }

  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }

  return {
    ok: Boolean(ytdlpVersion && ffmpegAvailable),
    ytdlpVersion,
    ffmpegAvailable,
  };
}

/**
 * Extracts available video metadata, quick download presets, and individual formats via yt-dlp.
 * @param {string} rawUrl
 */
export async function fetchVideoInfo(rawUrl) {
  const parsed = await validatePublicUrl(rawUrl);
  const url = parsed.toString();

  let stdout;
  try {
    const res = await execFileAsync(
      'yt-dlp',
      [
        '--dump-single-json',
        '--no-playlist',
        '--no-warnings',
        '--skip-download',
        '--socket-timeout',
        '20',
        '--',
        url,
      ],
      { maxBuffer: MAX_BUFFER, timeout: 45000 }
    );
    stdout = res.stdout;
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const friendly = stderr.split('\n').pop() || err.message || 'Failed to fetch video info.';
    throw new Error(friendly.replace(/^ERROR:\s*/i, ''));
  }

  const raw = JSON.parse(stdout);
  // Handle single-entry playlist wrappers (common on Instagram carousels or Twitter threads)
  const info = Array.isArray(raw.entries) && raw.entries.length > 0 ? raw.entries[0] : raw;

  const platform = detectPlatform(info.webpage_url || url);
  const rawFormats = Array.isArray(info.formats) ? info.formats : [];

  const cleanFormats = rawFormats
    .filter((f) => f.format_id && (f.vcodec !== 'none' || f.acodec !== 'none'))
    .map((f) => {
      const hasVideo = Boolean(f.vcodec && f.vcodec !== 'none');
      const hasAudio = Boolean(f.acodec && f.acodec !== 'none');
      const height = Number(f.height) || 0;
      const resolution = hasVideo
        ? height > 0
          ? `${height}p${f.fps && f.fps > 30 ? Math.round(f.fps) : ''}`
          : f.resolution || 'Video'
        : `${f.abr ? `${Math.round(f.abr)} kbps ` : ''}Audio`;

      const estimatedSize = f.filesize || f.filesize_approx || null;

      return {
        formatId: String(f.format_id),
        ext: f.ext || 'mp4',
        resolution,
        height,
        fps: f.fps || null,
        hasVideo,
        hasAudio,
        sizeBytes: estimatedSize,
        sizeText: formatBytes(estimatedSize),
        note: f.format_note || '',
      };
    })
    .sort((a, b) => {
      if (a.hasVideo !== b.hasVideo) return a.hasVideo ? -1 : 1;
      if (a.height !== b.height) return b.height - a.height;
      return (b.hasAudio ? 1 : 0) - (a.hasAudio ? 1 : 0);
    });

  const maxHeight = cleanFormats.reduce((max, f) => (f.hasVideo && f.height > max ? f.height : max), 0);

  const presets = [
    {
      id: 'best',
      label: maxHeight ? `Best Quality (${maxHeight}p MP4)` : 'Best Quality (MP4)',
      sublabel: 'Video + Audio merged',
      kind: 'video',
      badge: 'HD',
    },
  ];

  for (const target of [1080, 720, 480, 360]) {
    if (maxHeight >= target) {
      presets.push({
        id: `mp4_${target}`,
        label: `${target}p MP4`,
        sublabel: 'Standard MP4 with audio',
        kind: 'video',
        maxHeight: target,
        badge: target >= 720 ? 'HD' : 'SD',
      });
    }
  }

  presets.push({
    id: 'mp3',
    label: 'Audio Only (MP3)',
    sublabel: 'Extracted high-quality MP3',
    kind: 'audio',
    badge: 'MP3',
  });

  return {
    id: info.id || randomUUID(),
    title: info.title || 'Untitled Video',
    uploader: info.uploader || info.channel || info.creator || '',
    duration: info.duration || 0,
    durationText: formatDuration(info.duration),
    thumbnail: info.thumbnail || (Array.isArray(info.thumbnails) && info.thumbnails.at(-1)?.url) || '',
    platform,
    webpageUrl: info.webpage_url || url,
    presets,
    formats: cleanFormats.slice(0, 25),
  };
}

/**
 * Sanitizes a filename for safe filesystem & HTTP header delivery.
 * @param {string} name
 * @returns {string}
 */
function sanitizeBaseName(name) {
  return (name || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || 'video';
}

function broadcastJob(job) {
  const payload = JSON.stringify({
    id: job.id,
    status: job.status,
    progress: job.progress,
    speed: job.speed,
    eta: job.eta,
    message: job.message,
    fileName: job.fileName,
    fileSize: job.fileSize,
    error: job.error,
  });

  for (const res of job.listeners) {
    res.write(`data: ${payload}\n\n`);
  }
}

export async function cleanupJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return;

  if (job.ttlTimer) clearTimeout(job.ttlTimer);

  if (job.child && !job.child.killed) {
    job.child.kill('SIGTERM');
  }

  for (const res of job.listeners) {
    res.end();
  }
  job.listeners.clear();

  if (job.tempDir) {
    await fs.rm(job.tempDir, { recursive: true, force: true }).catch(() => {});
  }

  jobs.delete(jobId);
}

/**
 * Starts a background yt-dlp download/merge job in a dedicated temp folder.
 * @param {{ url: string, preset?: string, formatId?: string, hasVideo?: boolean, title?: string }} opts
 */
export async function startDownloadJob({ url, preset = 'best', formatId = '', hasVideo = true, title = 'video' }) {
  const parsed = await validatePublicUrl(url);
  const targetUrl = parsed.toString();

  const cleanFormatId = typeof formatId === 'string' && /^[a-zA-Z0-9_+-]{1,40}$/.test(formatId) ? formatId : '';

  const jobId = randomUUID();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vidfetch-'));
  const safeTitle = sanitizeBaseName(title);

  const job = {
    id: jobId,
    status: 'downloading',
    progress: 0,
    speed: '',
    eta: '',
    message: 'Starting download...',
    tempDir,
    filePath: null,
    fileName: null,
    fileSize: 0,
    error: null,
    child: null,
    listeners: new Set(),
    ttlTimer: setTimeout(() => cleanupJob(jobId), JOB_TTL_MS),
  };

  jobs.set(jobId, job);

  const outputTemplate = path.join(tempDir, `${safeTitle}.%(ext)s`);
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--newline',
    '--progress',
    '--progress-template',
    'download:PROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--socket-timeout',
    '25',
    '-o',
    outputTemplate,
  ];

  if (preset === 'mp3') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else if (cleanFormatId) {
    if (hasVideo) {
      args.push('-f', `${cleanFormatId}+ba/${cleanFormatId}/b`, '--merge-output-format', 'mp4');
    } else {
      args.push('-f', cleanFormatId);
    }
  } else if (preset && preset.startsWith('mp4_')) {
    const maxH = Number(preset.replace('mp4_', '')) || 720;
    args.push(
      '-f',
      `bv*[height<=${maxH}]+ba/b[height<=${maxH}]/bv*+ba/b`,
      '--merge-output-format',
      'mp4'
    );
  } else {
    args.push('-f', 'bv*+ba/b', '--merge-output-format', 'mp4');
  }

  args.push('--', targetUrl);

  const child = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  job.child = child;

  let stderrTail = '';
  let stdoutBuffer = '';

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed.startsWith('PROGRESS|')) {
      const [, pctStr = '', speedStr = '', etaStr = ''] = trimmed.split('|');
      const pct = parseFloat(pctStr.replace('%', '').trim());
      if (Number.isFinite(pct)) {
        job.progress = Math.min(99, Math.max(0, Math.round(pct)));
      }
      job.speed = speedStr.trim() === 'N/A' ? '' : speedStr.trim();
      job.eta = etaStr.trim() === 'N/A' ? '' : etaStr.trim();
      job.status = 'downloading';
      job.message = `Downloading ${job.progress}%${job.speed ? ` (${job.speed})` : ''}`;
      broadcastJob(job);
      return;
    }

    if (trimmed.startsWith('[Merger]') || trimmed.startsWith('[ExtractAudio]') || trimmed.startsWith('[Fixup')) {
      job.status = 'processing';
      job.progress = 99;
      job.message = preset === 'mp3' ? 'Converting audio to MP3...' : 'Merging video and audio...';
      broadcastJob(job);
    }
  };

  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? '';
    lines.forEach(handleLine);
  });

  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-1500);
  });

  child.on('error', (err) => {
    job.status = 'error';
    job.error = err.message || 'Failed to run yt-dlp.';
    job.message = job.error;
    broadcastJob(job);
  });

  child.on('close', async (code) => {
    if (stdoutBuffer) handleLine(stdoutBuffer);
    if (job.status === 'cancelled') return;

    if (code !== 0) {
      const lastLine = stderrTail.trim().split('\n').pop() || 'Download failed.';
      job.status = 'error';
      job.error = lastLine.replace(/^ERROR:\s*/i, '');
      job.message = job.error;
      broadcastJob(job);
      return;
    }

    try {
      const files = await fs.readdir(tempDir);
      const validFiles = files.filter((f) => !f.endsWith('.part') && !f.endsWith('.ytdl'));
      if (validFiles.length === 0) {
        throw new Error('No output file was produced.');
      }

      const fileName = validFiles[0];
      const filePath = path.join(tempDir, fileName);
      const stat = await fs.stat(filePath);

      job.filePath = filePath;
      job.fileName = fileName;
      job.fileSize = stat.size;
      job.progress = 100;
      job.status = 'ready';
      job.message = 'Ready! Starting file download...';
      broadcastJob(job);
    } catch (err) {
      job.status = 'error';
      job.error = err.message || 'Could not locate downloaded file.';
      job.message = job.error;
      broadcastJob(job);
    }
  });

  return job;
}

export function getJob(jobId) {
  return jobs.get(jobId) || null;
}

export async function cancelJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return false;
  job.status = 'cancelled';
  job.message = 'Cancelled by user.';
  broadcastJob(job);
  await cleanupJob(jobId);
  return true;
}
