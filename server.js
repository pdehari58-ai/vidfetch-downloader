import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cancelJob,
  checkDependencies,
  cleanupJob,
  fetchVideoInfo,
  getJob,
  startDownloadJob,
  validatePublicUrl,
} from './lib/ytdlp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

const app = express();
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});
app.use(express.json({ limit: '64kb' }));
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders(res, filePath) {
      if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      }
    },
  })
);

app.get('/api/health', async (_req, res) => {
  const deps = await checkDependencies();
  res.status(deps.ok ? 200 : 503).json(deps);
});

app.post('/api/info', async (req, res) => {
  try {
    const info = await fetchVideoInfo(req.body?.url);
    res.json(info);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not extract video info.' });
  }
});

app.post('/api/jobs', async (req, res) => {
  try {
    const { url, preset, formatId, hasVideo, title } = req.body || {};
    const job = await startDownloadJob({ url, preset, formatId, hasVideo, title });
    res.status(201).json({ jobId: job.id });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not start download.' });
  }
});

app.get('/api/jobs/:id/events', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Download job not found.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  job.listeners.add(res);
  res.write(
    `data: ${JSON.stringify({
      id: job.id,
      status: job.status,
      progress: job.progress,
      speed: job.speed,
      eta: job.eta,
      message: job.message,
      fileName: job.fileName,
      fileSize: job.fileSize,
      error: job.error,
    })}\n\n`
  );

  req.on('close', () => {
    job.listeners.delete(res);
  });
});

app.get('/api/jobs/:id/file', (req, res) => {
  const job = getJob(req.params.id);
  if (!job || job.status !== 'ready' || !job.filePath) {
    res.status(404).json({ error: 'File is not ready or has expired.' });
    return;
  }

  const fileName = job.fileName || 'video.mp4';
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  const encodedName = encodeURIComponent(fileName);

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(job.fileSize));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`
  );

  const stream = fs.createReadStream(job.filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read file.' });
    } else {
      res.end();
    }
  });

  res.on('finish', () => {
    // Keep file briefly in case mobile browser download manager re-probes
    setTimeout(() => cleanupJob(job.id), 60_000);
  });

  stream.pipe(res);
});

app.delete('/api/jobs/:id', async (req, res) => {
  const cancelled = await cancelJob(req.params.id);
  if (!cancelled) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/thumbnail', async (req, res) => {
  try {
    const parsed = await validatePublicUrl(String(req.query.url || ''));
    const upstream = await fetch(parsed.toString(), {
      signal: AbortSignal.timeout(10_000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; VidFetch/1.0)',
        Accept: 'image/*,*/*;q=0.8',
      },
    });

    if (!upstream.ok) {
      res.status(502).end();
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) {
      res.status(415).end();
      return;
    }

    const contentLength = Number(upstream.headers.get('content-length') || 0);
    if (contentLength > MAX_THUMBNAIL_BYTES) {
      res.status(413).end();
      return;
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (buffer.length > MAX_THUMBNAIL_BYTES) {
      res.status(413).end();
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buffer);
  } catch {
    res.status(400).end();
  }
});

app.use((err, _req, res, _next) => {
  res.status(500).json({ error: err?.message || 'Unexpected server error.' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`VidFetch server running at http://0.0.0.0:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
