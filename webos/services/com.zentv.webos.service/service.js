'use strict';

/**
 * ZenTV LG webOS Bundled Luna JS Service (com.zentv.webos.service)
 *
 * Pure zero-dependency Node.js implementation compatible with older and modern
 * LG webOS TV Node runtimes (webOS 4.x through webOS 24+).
 * Runs a local HTTP Stalker / StalkerHek / HLS Mode proxy on 127.0.0.1:17788
 * so BOTH the Web Player (hls.js) and the LG Hardware Player (<video> / mediaOption)
 * work seamlessly with Stalker portals, custom STB headers, cookies, watchdog heartbeats,
 * safe cross-origin redirects, and M3U8 playlist rewriting.
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const urlMod = require('url');
const net = require('net');

const PROXY_PORT = 17788;
const REQUEST_TIMEOUT_MS = 18000;
const SESSION_TTL_MS = 60 * 60 * 1000;
const LINK_REFRESH_COOLDOWN_MS = 10000;

const STB_PROFILES = {
  MAG420: {
    model: 'MAG420',
    userAgent: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG420 stbapp ver: 7 rev: 572 Safari/533.3',
    xUserAgent: 'Model: MAG420; Link: WiFi',
    hwVersion: '1.7-BD-00',
    imageVersion: '220',
    apiSignature: '263',
    imageDescription: 'ImageDescription: 2.20.05-420-Generic; ImageDate: Thu Nov 19 15:24:10 EET 2020; PORTAL version: 5.5.0; API Version: JS API version: 343; STB API version: 146; Firmware: Generic; Vendor: Infomir; Player Engine version: 0x58c',
  },
  MAG424: {
    model: 'MAG424',
    userAgent: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG424 stbapp ver: 7 rev: 572 Safari/533.3',
    xUserAgent: 'Model: MAG424; Link: WiFi',
    hwVersion: '1.7-BD-00',
    imageVersion: '220',
    apiSignature: '263',
    imageDescription: 'ImageDescription: 2.20.05-424; ImageDate: Thu Nov 19 15:24:10 EET 2020; PORTAL version: 5.5.0; API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x58c',
  },
  MAG322: {
    model: 'MAG322',
    userAgent: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG322 stbapp ver: 4 rev: 2721 Safari/533.3',
    xUserAgent: 'Model: MAG322; Link: WiFi',
    hwVersion: '1.16-BD-00',
    imageVersion: '218',
    apiSignature: '263',
    imageDescription: 'ImageDescription: 0.2.18-r23-pub-322; ImageDate: Tue Oct 16 14:30:22 EEST 2018; PORTAL version: 5.5.0; API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x566',
  },
  MAG254: {
    model: 'MAG254',
    userAgent: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2721 Mobile Safari/533.3',
    xUserAgent: 'Model: MAG254; Link: WiFi',
    hwVersion: '1.11-BD-00',
    imageVersion: '218',
    apiSignature: '262',
    imageDescription: 'ImageDescription: 0.2.18-r23-pub-254; ImageDate: Tue Oct 16 14:30:22 EEST 2018; PORTAL version: 5.5.0; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x566',
  },
  MAG250: {
    model: 'MAG250',
    userAgent: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3',
    xUserAgent: 'Model: MAG250; Link: WiFi',
    hwVersion: '1.7-BD-00',
    imageVersion: '216',
    apiSignature: '262',
    imageDescription: 'ImageDescription: 0.2.18-r14-pub-250; ImageDate: Fri May 20 16:40:28 EEST 2016; PORTAL version: 5.1.0; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x506',
  },
};

const sessions = new Map();
const hostStrategyCache = new Map();
let httpServer = null;

function getStbProfile(model) {
  const clean = String(model || 'MAG420').trim().toUpperCase().replace(/[\s-]/g, '');
  return STB_PROFILES[clean] || STB_PROFILES.MAG420;
}

function normalizeMac(raw) {
  const hex = String(raw || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g).join(':');
}

function deriveSerial(mac) {
  return crypto.createHash('md5').update(mac.toUpperCase()).digest('hex').slice(0, 13).toUpperCase();
}

function deriveDeviceId(mac, salt) {
  return crypto.createHash('sha256').update(mac.toUpperCase() + (salt || '')).digest('hex').toUpperCase();
}

function normalizePortalInput(rawUrl) {
  let clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (!/^https?:\/\//i.test(clean)) clean = 'http://' + clean;
  return clean;
}

function extractOrigin(rawUrl) {
  const p = urlMod.parse(normalizePortalInput(rawUrl));
  if (!p.protocol || !p.host) return '';
  return p.protocol + '//' + p.host;
}

function buildEndpointCandidates(rawPortalUrl, cachedEndpoint) {
  const normalized = normalizePortalInput(rawPortalUrl);
  const out = [];
  const add = function (u) {
    if (u && out.indexOf(u) === -1) out.push(u);
  };
  if (cachedEndpoint && String(cachedEndpoint).trim()) add(String(cachedEndpoint).trim());

  const p = urlMod.parse(normalized);
  const origin = extractOrigin(normalized);
  if (!origin) return out;

  let pathname = (p.pathname || '').replace(/\/+$/, '');
  if (/\.php$/i.test(pathname)) add(origin + pathname);
  if (/\/index\.html$/i.test(pathname)) pathname = pathname.replace(/\/index\.html$/i, '');
  if (/\/c$/i.test(pathname)) pathname = pathname.slice(0, -2);
  else if (/\/server\/load\.php$/i.test(pathname)) pathname = pathname.slice(0, -16);
  else if (/\/portal\.php$/i.test(pathname)) pathname = pathname.slice(0, -11);
  pathname = pathname.replace(/\/+$/, '');

  if (pathname) {
    if (/\/stalker_portal$/i.test(pathname)) {
      add(origin + pathname + '/server/load.php');
      add(origin + pathname + '/portal.php');
    } else {
      add(origin + pathname + '/portal.php');
      add(origin + pathname + '/server/load.php');
      add(origin + pathname + '/stalker_portal/server/load.php');
    }
  }
  add(origin + '/portal.php');
  add(origin + '/server/load.php');
  add(origin + '/stalker_portal/server/load.php');
  add(origin + '/c/server/load.php');
  return out;
}

function sameRootDomain(hostA, hostB) {
  const a = String(hostA || '').toLowerCase().replace(/\.$/, '');
  const b = String(hostB || '').toLowerCase().replace(/\.$/, '');
  if (!a || !b) return false;
  if (a === b) return true;
  if (net.isIP(a) || net.isIP(b)) return a === b;
  const pa = a.split('.');
  const pb = b.split('.');
  if (pa.length < 2 || pb.length < 2) return a === b;
  return pa.slice(-2).join('.') === pb.slice(-2).join('.');
}

function buildPortalHeaders(portal, tokenOverride) {
  const profile = getStbProfile(portal.stbModel);
  const mac = normalizeMac(portal.macAddress) || String(portal.macAddress || '').trim();
  const token = String(tokenOverride != null ? tokenOverride : portal.lastToken || '').trim();
  const refBase = String(portal.endpointUrl || portal.portalUrl || '')
    .split('/server/load.php')[0]
    .split('/portal.php')[0]
    .replace(/\/+$/, '');

  const h = {
    'User-Agent': profile.userAgent,
    'X-User-Agent': profile.xUserAgent,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'identity',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    Cookie: 'mac=' + mac + '; stb_lang=en; timezone=UTC',
  };
  if (refBase) h.Referer = refBase.endsWith('/c') ? refBase + '/' : refBase + '/c/';
  if (token) h.Authorization = 'Bearer ' + token;
  return h;
}

function cleanCmd(raw) {
  let s = String(raw || '').trim().replace(/^["']|["']$/g, '').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  ['ffmpeg ', 'ffrt ', 'ffrt2 ', 'ffrt3 ', 'ffrt4 ', 'auto '].forEach(function (prefix) {
    if (s.toLowerCase().indexOf(prefix) === 0) s = s.slice(prefix.length).trim();
  });
  const m = s.search(/https?:\/\//i);
  if (m >= 0) return s.slice(m).trim().split(/\s+/)[0];
  return s;
}

function repairPlayUrl(rawUrl, mac, streamId, preferM3u8) {
  const trimmed = String(rawUrl || '').trim();
  if (trimmed.toLowerCase().indexOf('/play/') === -1 || trimmed.toLowerCase().indexOf('.php') === -1) {
    return trimmed;
  }
  const qIdx = trimmed.indexOf('?');
  if (qIdx < 0) return trimmed;
  const base = trimmed.slice(0, qIdx);
  const query = trimmed.slice(qIdx + 1);
  const isLive = base.toLowerCase().indexOf('/play/live.php') !== -1;

  const rebuilt = query.split('&').filter(Boolean).map(function (seg) {
    const eq = seg.indexOf('=');
    const k = eq >= 0 ? seg.slice(0, eq) : seg;
    let v = eq >= 0 ? seg.slice(eq + 1) : '';
    const lk = k.toLowerCase();
    if (lk === 'mac' && mac && (!v || v.toLowerCase().indexOf('%3a') !== -1)) v = mac;
    else if (lk === 'stream' && !v && streamId) v = streamId;
    else if (lk === 'extension' && isLive) {
      const vl = v.toLowerCase();
      if (!vl || vl === 'null' || vl === 'hls' || (vl === 'ts' && preferM3u8) || (vl === 'm3u8' && !preferM3u8)) {
        v = preferM3u8 ? 'm3u8' : 'ts';
      }
    } else {
      v = v.replace(/ /g, '%20');
    }
    return k + '=' + v;
  });
  return base + '?' + rebuilt.join('&');
}

function rawRequest(targetUrl, headers, timeoutMs, maxRedirects) {
  const left = maxRedirects == null ? 5 : maxRedirects;
  return new Promise(function (resolve, reject) {
    const parsed = urlMod.parse(targetUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return reject(new Error('Unsupported URL scheme'));
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.path || '/',
        method: 'GET',
        headers: headers,
        timeout: timeoutMs || REQUEST_TIMEOUT_MS,
        rejectUnauthorized: false,
      },
      function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && left > 0) {
          res.resume();
          const nextUrl = urlMod.resolve(targetUrl, res.headers.location);
          const nextParsed = urlMod.parse(nextUrl);
          const nextHeaders = Object.assign({}, headers);
          if (!sameRootDomain(parsed.hostname, nextParsed.hostname)) {
            delete nextHeaders.Cookie;
            delete nextHeaders.Authorization;
            delete nextHeaders.Referer;
          }
          return rawRequest(nextUrl, nextHeaders, timeoutMs, left - 1).then(resolve, reject);
        }
        resolve({ res: res, finalUrl: targetUrl });
      }
    );
    req.on('timeout', function () {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

function fetchText(targetUrl, headers, timeoutMs) {
  return rawRequest(targetUrl, headers, timeoutMs || REQUEST_TIMEOUT_MS, 5).then(function (out) {
    return new Promise(function (resolve, reject) {
      const chunks = [];
      out.res.on('data', function (c) { chunks.push(c); });
      out.res.on('end', function () {
        resolve({
          status: out.res.statusCode,
          finalUrl: out.finalUrl,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      out.res.on('error', reject);
    });
  });
}

function fetchJson(targetUrl, headers) {
  return fetchText(targetUrl, headers, REQUEST_TIMEOUT_MS).then(function (r) {
    if (r.status < 200 || r.status >= 300) throw new Error('Portal returned HTTP ' + r.status);
    return JSON.parse(r.text.trim());
  });
}

function authenticatePortal(portal) {
  const mac = normalizeMac(portal.macAddress);
  if (!mac) return Promise.reject(new Error('Invalid MAC address'));
  const candidates = buildEndpointCandidates(portal.portalUrl, portal.endpointUrl);
  const serialNumber = portal.serialNumber || deriveSerial(mac);
  const deviceId = portal.deviceId || deriveDeviceId(mac);
  const profile = getStbProfile(portal.stbModel);

  let idx = 0;
  function tryNext(lastErr) {
    if (idx >= candidates.length) {
      return Promise.reject(lastErr || new Error('Could not reach portal endpoint'));
    }
    const endpoint = candidates[idx++];
    const cand = Object.assign({}, portal, {
      endpointUrl: endpoint,
      macAddress: mac,
      serialNumber: serialNumber,
      deviceId: deviceId,
      stbModel: profile.model,
    });
    const hsUrl = endpoint + '?type=stb&action=handshake&token=' + encodeURIComponent(portal.lastToken || '') + '&JsHttpRequest=1-xml';
    return fetchJson(hsUrl, buildPortalHeaders(cand, portal.lastToken || ''))
      .then(function (hs) {
        const token = String((hs && hs.js && hs.js.token) || portal.lastToken || '').trim();
        if (!token) return tryNext(new Error('Portal returned empty token'));
        cand.lastToken = token;
        return { portal: cand, endpointUrl: endpoint, token: token, stbModel: profile.model, watchdogTimeoutSec: 25 };
      })
      .catch(function (err) {
        return tryNext(err);
      });
  }
  return tryNext(null);
}

function createStreamLink(portal, mediaType, cmd, seriesNumber, streamId, preferM3u8) {
  const ready = portal.lastToken && portal.endpointUrl
    ? Promise.resolve({ portal: portal })
    : authenticatePortal(portal);

  return ready.then(function (auth) {
    const p = auth.portal;
    const qp = [
      'type=' + encodeURIComponent(mediaType === 'series' ? 'vod' : mediaType),
      'action=create_link',
      'cmd=' + encodeURIComponent(cmd),
      'series=' + encodeURIComponent(String(seriesNumber || 0)),
      'forced_storage=undefined',
      'disable_ad=0',
      'download=0',
      'JsHttpRequest=1-xml',
    ];
    if (streamId && mediaType === 'itv') qp.push('ch_id=' + encodeURIComponent(streamId));

    return fetchJson(p.endpointUrl + '?' + qp.join('&'), buildPortalHeaders(p, p.lastToken)).then(function (parsed) {
      const js = parsed && parsed.js;
      let rawLink = typeof js === 'string' ? js : String((js && (js.cmd || js.url || js.stream_url || js.link)) || parsed.cmd || parsed.url || '');
      let playToken = String((js && js.play_token) || parsed.play_token || '').trim();
      let cleaned = cleanCmd(rawLink);
      if (!cleaned) throw new Error('Empty stream link from portal');
      if (cleaned.charAt(0) === '/') cleaned = extractOrigin(p.endpointUrl || p.portalUrl) + cleaned;
      if (playToken && cleaned.toLowerCase().indexOf('play_token=') === -1) {
        cleaned += (cleaned.indexOf('?') >= 0 ? '&' : '?') + 'play_token=' + encodeURIComponent(playToken);
      }
      if (mediaType === 'itv') cleaned = repairPlayUrl(cleaned, p.macAddress, streamId || '', Boolean(preferM3u8));
      return { url: cleaned, portal: p };
    });
  });
}

function buildHlsCandidates(rawUrl) {
  const out = [{ url: rawUrl, strategy: 'original' }];
  const qIdx = rawUrl.indexOf('?');
  const basePath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const query = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';
  const pairs = query ? query.split('&').filter(Boolean) : [];

  function setParam(key, val) {
    let found = false;
    const next = pairs.map(function (seg) {
      const eq = seg.indexOf('=');
      const k = eq >= 0 ? seg.slice(0, eq) : seg;
      if (k.toLowerCase() === key.toLowerCase()) { found = true; return k + '=' + val; }
      return seg;
    });
    if (!found) next.push(key + '=' + val);
    return basePath + '?' + next.join('&');
  }

  ['extension', 'output', 'format', 'type'].forEach(function (k) {
    out.push({ url: setParam(k, k === 'type' ? 'hls' : 'm3u8'), strategy: 'param:' + k });
  });
  if (/\.ts$/i.test(basePath)) {
    out.push({ url: basePath.replace(/\.ts$/i, '.m3u8') + (query ? '?' + query : ''), strategy: 'path:.ts->.m3u8' });
  }
  return out;
}

function probeStreamKind(targetUrl, headers) {
  return rawRequest(targetUrl, headers, 6500, 5).then(function (out) {
    return new Promise(function (resolve) {
      if (out.res.statusCode < 200 || out.res.statusCode >= 300) {
        out.res.resume();
        return resolve({ kind: 'invalid', finalUrl: out.finalUrl });
      }
      let done = false;
      out.res.once('data', function (chunk) {
        done = true;
        out.res.destroy();
        if (chunk.length > 0 && chunk[0] === 0x47 && (chunk.length < 189 || chunk[188] === 0x47)) {
          return resolve({ kind: 'mpegts', finalUrl: out.finalUrl });
        }
        const txt = chunk.slice(0, 512).toString('utf8').replace(/^\uFEFF/, '').trim();
        if (/^#EXTM3U|#EXT-X-STREAM-INF|#EXT-X-TARGETDURATION|#EXTINF:/i.test(txt)) {
          return resolve({ kind: 'hls', finalUrl: out.finalUrl });
        }
        return resolve({ kind: 'unknown', finalUrl: out.finalUrl });
      });
      out.res.once('end', function () {
        if (!done) resolve({ kind: 'unknown', finalUrl: out.finalUrl });
      });
      out.res.once('error', function () {
        if (!done) resolve({ kind: 'invalid', finalUrl: out.finalUrl });
      });
    });
  }).catch(function () {
    return { kind: 'invalid', finalUrl: targetUrl };
  });
}

function resolveBestStream(rawUrl, portal, mediaType, hlsMode) {
  const lower = rawUrl.split('?')[0].toLowerCase();
  if (mediaType !== 'itv' && /\.(mp4|mkv|avi|mov|webm)$/i.test(lower)) {
    return Promise.resolve({ url: rawUrl, streamKind: 'file', strategy: 'direct-vod' });
  }
  if (!hlsMode || mediaType !== 'itv') {
    const isHls = /\.m3u8?(\?|$)/i.test(rawUrl);
    return Promise.resolve({ url: rawUrl, streamKind: isHls ? 'hls' : mediaType === 'itv' ? 'mpegts' : 'file', strategy: 'direct' });
  }
  const headers = buildPortalHeaders(portal, portal.lastToken);
  const origin = extractOrigin(rawUrl);
  const cached = hostStrategyCache.get(origin);
  let candidates = buildHlsCandidates(rawUrl);
  if (cached) {
    candidates.sort(function (a, b) {
      return a.strategy === cached ? -1 : b.strategy === cached ? 1 : 0;
    });
  }
  let idx = 0;
  function next() {
    if (idx >= candidates.length) {
      return Promise.resolve({ url: rawUrl, streamKind: 'mpegts', strategy: 'fallback-mpegts' });
    }
    const c = candidates[idx++];
    return probeStreamKind(c.url, headers).then(function (r) {
      if (r.kind === 'hls') {
        hostStrategyCache.set(origin, c.strategy);
        return { url: r.finalUrl, streamKind: 'hls', strategy: c.strategy };
      }
      return next();
    });
  }
  return next();
}

function rewriteM3u8(text, baseUrl, subPrefix, segPrefix) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) { out.push(lines[i]); continue; }
    if (trimmed.charAt(0) === '#') {
      out.push(trimmed.replace(/URI="([^"]+)"/g, function (m, rawUri) {
        const abs = urlMod.resolve(baseUrl, rawUri);
        return 'URI="' + (/\.m3u8?(\?|$)/i.test(abs) ? subPrefix : segPrefix) + encodeURIComponent(abs) + '"';
      }));
    } else {
      const abs = urlMod.resolve(baseUrl, trimmed);
      const isPl = /\.m3u8?(\?|$)/i.test(abs) || /^#EXT-X-STREAM-INF/i.test(out[out.length - 1] || '');
      out.push((isPl ? subPrefix : segPrefix) + encodeURIComponent(abs));
    }
  }
  return out.join('\n');
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function startProxyServer() {
  if (httpServer) return;
  httpServer = http.createServer(function (req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      return res.end();
    }

    const parsed = urlMod.parse(req.url || '/', true);
    const pathname = parsed.pathname || '/';

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'ZenTV webOS Proxy Service', activeSessions: sessions.size });
    }

    if (pathname === '/api/stalker/connect' && req.method === 'POST') {
      return readJsonBody(req)
        .then(function (b) { return authenticatePortal(b.portal); })
        .then(function (r) { sendJson(res, 200, r); })
        .catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    if (pathname === '/api/stalker/categories' && req.method === 'POST') {
      return readJsonBody(req).then(function (b) {
        const portal = b.portal;
        const mediaType = b.mediaType || 'itv';
        const ready = portal.lastToken && portal.endpointUrl ? Promise.resolve({ portal: portal }) : authenticatePortal(portal);
        return ready.then(function (auth) {
          const action = mediaType === 'itv' ? 'get_genres' : 'get_categories';
          const u = auth.portal.endpointUrl + '?type=' + mediaType + '&action=' + action + '&JsHttpRequest=1-xml';
          return fetchJson(u, buildPortalHeaders(auth.portal, auth.portal.lastToken)).then(function (json) {
            const list = Array.isArray(json.js) ? json.js : [];
            const cats = [{ id: '*', title: mediaType === 'itv' ? 'All Channels' : mediaType === 'vod' ? 'All Movies' : 'All Shows', mediaType: mediaType, isAllCategory: true }];
            list.forEach(function (row) {
              if (row && row.id && row.title && row.id !== '*') {
                cats.push({ id: String(row.id), title: String(row.title), mediaType: mediaType });
              }
            });
            sendJson(res, 200, { categories: cats, portal: auth.portal });
          });
        });
      }).catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    if (pathname === '/api/stalker/list' && req.method === 'POST') {
      return readJsonBody(req).then(function (b) {
        const portal = b.portal;
        const mediaType = b.mediaType || 'itv';
        const ready = portal.lastToken && portal.endpointUrl ? Promise.resolve({ portal: portal }) : authenticatePortal(portal);
        return ready.then(function (auth) {
          const p = auth.portal;
          const page = Math.max(1, Number(b.page || 1));
          const cat = b.categoryId && b.categoryId !== '*' ? b.categoryId : '*';
          const qp = [
            'type=' + mediaType,
            'action=get_ordered_list',
            'p=' + page,
            'sortby=' + (mediaType === 'itv' ? 'number' : 'added'),
            'fav=0&hd=0&JsHttpRequest=1-xml',
            (mediaType === 'itv' ? 'genre=' : 'category=') + encodeURIComponent(cat),
          ];
          if (b.search) qp.push('search=' + encodeURIComponent(b.search));
          if (b.movieId) qp.push('movie_id=' + encodeURIComponent(b.movieId));
          if (b.seasonId) qp.push('season_id=' + encodeURIComponent(b.seasonId));

          return fetchJson(p.endpointUrl + '?' + qp.join('&'), buildPortalHeaders(p, p.lastToken)).then(function (json) {
            const js = (json && json.js) || {};
            const data = Array.isArray(js.data) ? js.data : [];
            const origin = extractOrigin(p.endpointUrl || p.portalUrl);
            const items = data.map(function (obj) {
              const rawLogo = String(obj.logo || obj.screenshot_uri || obj.cover || '').trim();
              let logoUrl = null;
              if (rawLogo) {
                logoUrl = /^https?:\/\//i.test(rawLogo) ? rawLogo : rawLogo.charAt(0) === '/' ? origin + rawLogo : mediaType === 'itv' ? origin + '/stalker_portal/misc/logos/320/' + rawLogo : origin + '/' + rawLogo;
              }
              const isSeries = mediaType === 'series' || obj.is_series === 1 || obj.is_series === '1';
              const kind = b.seasonId ? 'episode' : b.movieId ? ((obj.is_season === 1 || !obj.cmd) ? 'folder' : 'episode') : mediaType === 'vod' ? (isSeries ? 'show' : 'movie') : mediaType === 'series' ? 'show' : 'channel';
              return {
                id: String(obj.id || obj.name || ''),
                portalId: p.id,
                mediaType: mediaType,
                kind: kind,
                name: String(obj.name || obj.o_name || obj.title || 'Untitled'),
                number: obj.number ? String(obj.number) : undefined,
                cmd: String(obj.cmd || ''),
                logoUrl: logoUrl,
                year: obj.year ? String(obj.year) : undefined,
                rating: obj.rating_imdb ? String(obj.rating_imdb) : obj.rating ? String(obj.rating) : undefined,
                movieId: obj.video_id ? String(obj.video_id) : b.movieId || (kind === 'show' ? String(obj.id) : undefined),
                seasonId: b.seasonId || (kind === 'folder' ? String(obj.id) : undefined),
                seriesNumbers: Array.isArray(obj.series) ? obj.series.map(Number).filter(Boolean) : undefined,
                streamId: String(obj.ch_id || obj.id || ''),
              };
            });
            const total = Number(js.total_items || items.length);
            const perPage = Math.max(1, Number(js.max_page_items || data.length || 14));
            sendJson(res, 200, {
              result: { items: items, totalItems: total, page: page, hasMore: page * perPage < total && data.length > 0 },
              portal: p,
            });
          });
        });
      }).catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    if (pathname === '/api/stalker/resolve' && req.method === 'POST') {
      return readJsonBody(req).then(function (b) {
        const mediaType = b.mediaType || 'itv';
        const hlsMode = Boolean(b.hlsMode);
        const stalkerhek = Boolean(b.stalkerhekEnabled);
        return createStreamLink(b.portal, mediaType, b.cmd, b.seriesNumber, b.streamId, hlsMode).then(function (linkRes) {
          if (!stalkerhek && !hlsMode) {
            const isHls = /\.m3u8?(\?|$)/i.test(linkRes.url);
            return sendJson(res, 200, {
              playUrl: linkRes.url,
              streamKind: isHls ? 'hls' : mediaType === 'itv' ? 'mpegts' : 'file',
              upstreamUrl: linkRes.url,
              usedStalkerhek: false,
              usedHlsMode: false,
              hlsStrategy: 'direct',
              portalToken: linkRes.portal.lastToken,
            });
          }
          return resolveBestStream(linkRes.url, linkRes.portal, mediaType, hlsMode).then(function (best) {
            const sid = crypto.randomBytes(10).toString('hex');
            const session = {
              id: sid,
              portal: linkRes.portal,
              mediaType: mediaType,
              cmd: b.cmd,
              seriesNumber: b.seriesNumber,
              streamId: b.streamId,
              hlsMode: hlsMode,
              upstreamUrl: best.url,
              streamKind: best.streamKind,
              lastRefreshedAt: Date.now(),
              watchdogTimer: stalkerhek
                ? setInterval(function () {
                    const u = linkRes.portal.endpointUrl + '?action=get_events&event_active_id=0&init=0&type=watchdog&cur_play_type=1&JsHttpRequest=1-xml';
                    rawRequest(u, buildPortalHeaders(linkRes.portal, linkRes.portal.lastToken), 6000, 2)
                      .then(function (o) { o.res.resume(); })
                      .catch(function () {});
                  }, 25000)
                : null,
            };
            sessions.set(sid, session);
            sendJson(res, 200, {
              sessionId: sid,
              playUrl: best.streamKind === 'hls' ? '/api/stalkerhek/live/' + sid + '/index.m3u8' : '/api/stalkerhek/live/' + sid + '/stream.ts',
              streamKind: best.streamKind,
              upstreamUrl: best.url,
              usedStalkerhek: stalkerhek,
              usedHlsMode: hlsMode,
              hlsStrategy: best.strategy,
              portalToken: linkRes.portal.lastToken,
            });
          });
        });
      }).catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    const delMatch = pathname.match(/^\/api\/stalkerhek\/session\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
      const s = sessions.get(delMatch[1]);
      if (s && s.watchdogTimer) clearInterval(s.watchdogTimer);
      sessions.delete(delMatch[1]);
      return sendJson(res, 200, { ok: Boolean(s) });
    }

    const m3uMatch = pathname.match(/^\/api\/stalkerhek\/live\/([^/]+)\/(index\.m3u8|sub)$/);
    if (m3uMatch) {
      const s = sessions.get(m3uMatch[1]);
      if (!s) { res.writeHead(404); return res.end('Session expired'); }
      const target = m3uMatch[2] === 'index.m3u8' ? s.upstreamUrl : String(parsed.query.url || '');
      if (!target) { res.writeHead(400); return res.end('Missing url'); }
      return fetchText(target, buildPortalHeaders(s.portal, s.portal.lastToken), 20000).then(function (out) {
        const origin = 'http://127.0.0.1:' + PROXY_PORT;
        const rewritten = rewriteM3u8(
          out.text,
          out.finalUrl,
          origin + '/api/stalkerhek/live/' + s.id + '/sub?url=',
          origin + '/api/stalkerhek/live/' + s.id + '/seg?url='
        );
        s.lastRefreshedAt = Date.now();
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(rewritten);
      }).catch(function (e) { res.writeHead(502); res.end(e.message); });
    }

    const segMatch = pathname.match(/^\/api\/stalkerhek\/live\/([^/]+)\/(seg|stream\.ts)$/);
    if (segMatch) {
      const s = sessions.get(segMatch[1]);
      if (!s) { res.writeHead(404); return res.end('Session expired'); }
      const target = segMatch[2] === 'stream.ts' ? s.upstreamUrl : String(parsed.query.url || '');
      if (!target) { res.writeHead(400); return res.end('Missing url'); }
      const h = buildPortalHeaders(s.portal, s.portal.lastToken);
      if (req.headers.range) h.Range = req.headers.range;
      return rawRequest(target, h, 30000, 5).then(function (out) {
        const respHeaders = { 'Access-Control-Allow-Origin': '*' };
        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach(function (k) {
          if (out.res.headers[k]) respHeaders[k] = out.res.headers[k];
        });
        res.writeHead(out.res.statusCode || 200, respHeaders);
        req.on('close', function () { out.res.destroy(); });
        out.res.pipe(res);
      }).catch(function (e) { if (!res.headersSent) { res.writeHead(502); res.end(e.message); } });
    }

    if (pathname === '/api/stalker/image') {
      const target = String(parsed.query.url || '');
      if (!target) { res.writeHead(400); return res.end(); }
      return rawRequest(target, buildPortalHeaders({ macAddress: parsed.query.mac || '00:1A:79:00:00:00', portalUrl: target }, null), 8000, 3)
        .then(function (out) {
          res.writeHead(out.res.statusCode || 200, {
            'Content-Type': out.res.headers['content-type'] || 'image/png',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=86400',
          });
          out.res.pipe(res);
        })
        .catch(function () { res.writeHead(404); res.end(); });
    }

    res.writeHead(404);
    res.end('Not found');
  });

  httpServer.listen(PROXY_PORT, '127.0.0.1', function () {
    // Bound locally inside LG webOS TV
  });
}

// Periodically expire idle sessions
setInterval(function () {
  const now = Date.now();
  sessions.forEach(function (s, id) {
    if (now - s.lastRefreshedAt > SESSION_TTL_MS) {
      if (s.watchdogTimer) clearInterval(s.watchdogTimer);
      sessions.delete(id);
    }
  });
}, 5 * 60 * 1000);

// Register as LG webOS Luna Service when webos-service module is present
try {
  const Service = require('webos-service');
  const service = new Service('com.zentv.webos.service');
  service.register('start', function (message) {
    startProxyServer();
    message.respond({ ok: true, port: PROXY_PORT });
  });
  service.register('health', function (message) {
    message.respond({ ok: true, port: PROXY_PORT, activeSessions: sessions.size });
  });
} catch (_err) {
  // Standalone Node execution fallback (for local testing)
  startProxyServer();
}
