import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { StalkerMediaType, StalkerPortal } from './src/types.ts';
import {
  assertSafeExternalUrl,
  authenticatePortal,
  buildPortalHeaders,
  createStreamLink,
  getCategories,
  getOrderedList,
} from './server/stalkerEngine.ts';
import {
  createStalkerHekSession,
  destroyStalkerHekSession,
  getStalkerHekStats,
  handleIndexPlaylist,
  handleMediaProxy,
  handleSubPlaylist,
} from './server/stalkerhekProxy.ts';
import {
  destroyMatchSession,
  fetchTodayMatches,
  handleMatchImageProxy,
  handleMatchIndexPlaylist,
  handleMatchSegmentProxy,
  handleMatchSubPlaylist,
  resolveMatchStreams,
} from './server/matchesEngine.ts';
import {
  annotateMatchesWithBeinSchedule,
  getBeinSchedule,
} from './server/beinSchedule.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

function validatePortalBody(raw: unknown): StalkerPortal {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Missing portal configuration.');
  }
  const p = raw as Partial<StalkerPortal>;
  if (!p.portalUrl || typeof p.portalUrl !== 'string') {
    throw new Error('Portal URL is required.');
  }
  if (!p.macAddress || typeof p.macAddress !== 'string') {
    throw new Error('MAC address is required.');
  }
  return {
    id: String(p.id || 'temp'),
    name: String(p.name || 'Portal'),
    portalUrl: p.portalUrl.trim(),
    endpointUrl: p.endpointUrl ? String(p.endpointUrl).trim() : null,
    macAddress: p.macAddress.trim(),
    serialNumber: p.serialNumber ? String(p.serialNumber).trim() : '',
    deviceId: p.deviceId ? String(p.deviceId).trim() : '',
    lastToken: p.lastToken ? String(p.lastToken).trim() : null,
    stbModel: p.stbModel ? (String(p.stbModel) as StalkerPortal['stbModel']) : undefined,
    createdAt: Number(p.createdAt || Date.now()),
  };
}

function getMediaType(raw: unknown): StalkerMediaType {
  if (raw === 'vod' || raw === 'series' || raw === 'itv') return raw;
  return 'itv';
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'ZenTV webOS Proxy',
    ...getStalkerHekStats(),
  });
});

app.post('/api/stalker/connect', async (req, res) => {
  try {
    const portal = validatePortalBody(req.body?.portal);
    const result = await authenticatePortal(portal);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to connect portal.' });
  }
});

app.post('/api/stalker/categories', async (req, res) => {
  try {
    const portal = validatePortalBody(req.body?.portal);
    const mediaType = getMediaType(req.body?.mediaType);
    const data = await getCategories(portal, mediaType);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load categories.' });
  }
});

app.post('/api/stalker/list', async (req, res) => {
  try {
    const portal = validatePortalBody(req.body?.portal);
    const mediaType = getMediaType(req.body?.mediaType);
    const data = await getOrderedList({
      portal,
      mediaType,
      categoryId: req.body?.categoryId ? String(req.body.categoryId) : '*',
      page: Number(req.body?.page || 1),
      search: req.body?.search ? String(req.body.search) : '',
      movieId: req.body?.movieId ? String(req.body.movieId) : undefined,
      seasonId: req.body?.seasonId ? String(req.body.seasonId) : undefined,
    });
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load content list.' });
  }
});

app.post('/api/stalker/resolve', async (req, res) => {
  try {
    const portal = validatePortalBody(req.body?.portal);
    const mediaType = getMediaType(req.body?.mediaType);
    const cmd = String(req.body?.cmd || '').trim();
    const hlsMode = Boolean(req.body?.hlsMode);
    const stalkerhekEnabled = Boolean(req.body?.stalkerhekEnabled);
    const seriesNumber = req.body?.seriesNumber ? Number(req.body.seriesNumber) : undefined;
    const streamId = req.body?.streamId ? String(req.body.streamId) : undefined;

    if (!cmd) {
      res.status(400).json({ error: 'Missing stream command.' });
      return;
    }

    if (stalkerhekEnabled || hlsMode) {
      const session = await createStalkerHekSession({
        portal,
        mediaType,
        cmd,
        seriesNumber,
        streamId,
        hlsMode,
        stalkerhekEnabled,
      });

      const playPath =
        session.streamKind === 'hls'
          ? `/api/stalkerhek/live/${session.id}/index.m3u8`
          : session.streamKind === 'file'
            ? `/api/stalkerhek/live/${session.id}/stream.mp4`
            : `/api/stalkerhek/live/${session.id}/stream.ts`;

      res.json({
        sessionId: session.id,
        playUrl: playPath,
        streamKind: session.streamKind,
        upstreamUrl: session.upstreamUrl,
        usedStalkerhek: stalkerhekEnabled,
        usedHlsMode: hlsMode,
        hlsStrategy: session.hlsStrategy,
        portalToken: session.portal.lastToken,
      });
      return;
    }

    const { url, portal: updatedPortal } = await createStreamLink({
      portal,
      mediaType,
      cmd,
      seriesNumber,
      streamId,
      preferM3u8: false,
    });
    const isHls = /\.m3u8?(\?|$)/i.test(url);
    const isVodFile = mediaType !== 'itv' && /\.(mp4|mkv|avi|mov|webm)(\?|$)/i.test(url);
    res.json({
      playUrl: url,
      streamKind: isHls ? 'hls' : isVodFile ? 'file' : 'mpegts',
      upstreamUrl: url,
      usedStalkerhek: false,
      usedHlsMode: false,
      hlsStrategy: 'direct',
      portalToken: updatedPortal.lastToken,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resolve stream link.' });
  }
});

// StalkerHek HLS & MPEG-TS Proxy Routes
app.get('/api/stalkerhek/live/:sessionId/index.m3u8', handleIndexPlaylist);
app.get('/api/stalkerhek/live/:sessionId/sub', handleSubPlaylist);
app.get('/api/stalkerhek/live/:sessionId/seg', (req, res) => handleMediaProxy(req, res, false));
app.get('/api/stalkerhek/live/:sessionId/stream.ts', (req, res) => handleMediaProxy(req, res, true));
app.get('/api/stalkerhek/live/:sessionId/stream.mp4', (req, res) => handleMediaProxy(req, res, true));
app.delete('/api/stalkerhek/session/:sessionId', (req, res) => {
  const removed = destroyStalkerHekSession(String(req.params.sessionId || ''));
  res.json({ ok: removed });
});

// Lightweight image proxy for portal logos/posters requiring STB headers
app.get('/api/stalker/image', async (req, res) => {
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) {
    res.status(400).end();
    return;
  }
  try {
    await assertSafeExternalUrl(targetUrl);
    const headers = buildPortalHeaders({
      macAddress: String(req.query.mac || '00:1A:79:00:00:00'),
      portalUrl: targetUrl,
      endpointUrl: null,
      lastToken: null,
      stbModel: 'MAG420',
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const upstream = await fetch(targetUrl, { headers, signal: controller.signal }).finally(() =>
      clearTimeout(timer)
    );
    if (!upstream.ok || !upstream.body) {
      res.status(404).end();
      return;
    }
    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      res.status(415).end();
      return;
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const stream = Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream);
    stream.pipe(res);
  } catch {
    res.status(502).end();
  }
});

// Matches API & Referer/Origin HLS Proxy Routes (ZenTV fabor-tv.to/fabor5/ source)
app.get('/api/matches', async (req, res) => {
  try {
    const mode = String(req.query.mode || '');
    const data = await fetchTodayMatches();
    const matches =
      mode === 'bein_ar' ? await annotateMatchesWithBeinSchedule(data.matches) : data.matches;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ matches, fetchedAt: data.fetchedAt });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load matches.' });
  }
});

app.get('/api/matches/bein-schedule', async (req, res) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const data = await getBeinSchedule(refresh);
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    res
      .status(502)
      .json({ error: err instanceof Error ? err.message : 'Failed to load beIN schedule.' });
  }
});

app.post('/api/matches/resolve', async (req, res) => {
  try {
    const watchUrl = String(req.body?.watchUrl || '').trim();
    const externalMatchId = req.body?.externalMatchId ? String(req.body.externalMatchId) : '';
    const matchCardId = req.body?.matchCardId ? String(req.body.matchCardId) : '';
    if (!watchUrl) {
      res.status(400).json({ error: 'Missing watchUrl.' });
      return;
    }
    const result = await resolveMatchStreams({ watchUrl, externalMatchId, matchCardId });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resolve match streams.' });
  }
});

app.get('/api/matches/proxy/:sessionId/:serverIdx/index.m3u8', handleMatchIndexPlaylist);
app.get('/api/matches/proxy/:sessionId/:serverIdx/sub', handleMatchSubPlaylist);
app.get('/api/matches/proxy/:sessionId/:serverIdx/seg', handleMatchSegmentProxy);
app.get('/api/matches/image', handleMatchImageProxy);
app.delete('/api/matches/session/:sessionId', (req, res) => {
  const removed = destroyMatchSession(String(req.params.sessionId || ''));
  res.json({ ok: removed });
});

async function start() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZenTV webOS server listening on http://localhost:${PORT}`);
  });
}

void start();
