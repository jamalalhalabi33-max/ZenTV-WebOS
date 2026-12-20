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
const zlib = require('zlib');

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

const STB_MODEL_ORDER = ['MAG420', 'MAG424', 'MAG322', 'MAG254', 'MAG250'];

function getStbFallbackOrder(preferred) {
  const clean = String(preferred || '').trim().toUpperCase().replace(/[\s-]/g, '');
  const list = [];
  if (clean && STB_PROFILES[clean]) list.push(STB_PROFILES[clean]);
  STB_MODEL_ORDER.forEach(function (m) {
    if (m !== clean && STB_PROFILES[m]) list.push(STB_PROFILES[m]);
  });
  return list;
}

function detectHintedModel(profJs) {
  const fields = [profJs.stb_type, profJs.default_stb_type, profJs.model, profJs.allowed_stb_types];
  for (let i = 0; i < fields.length; i++) {
    const raw = fields[i];
    const txt = Array.isArray(raw) ? raw.join(' ') : String(raw || '');
    const upper = txt.toUpperCase();
    for (let j = 0; j < STB_MODEL_ORDER.length; j++) {
      if (upper.indexOf(STB_MODEL_ORDER[j]) !== -1) return STB_MODEL_ORDER[j];
    }
  }
  return null;
}

function authenticatePortal(portal) {
  const mac = normalizeMac(portal.macAddress);
  if (!mac) return Promise.reject(new Error('Invalid MAC address'));
  const candidates = buildEndpointCandidates(portal.portalUrl, portal.endpointUrl);
  const serialNumber = portal.serialNumber || deriveSerial(mac);
  const deviceId = portal.deviceId || deriveDeviceId(mac);
  const profiles = getStbFallbackOrder(portal.stbModel);

  let epIdx = 0;
  let profIdx = 0;
  let endpointResponded = false;
  let fallbackResult = null;
  let lastError = new Error('Could not reach portal endpoint');

  function step() {
    if (epIdx >= candidates.length) {
      return fallbackResult ? Promise.resolve(fallbackResult) : Promise.reject(lastError);
    }
    if (profIdx >= profiles.length) {
      if (fallbackResult) return Promise.resolve(fallbackResult);
      epIdx++;
      profIdx = 0;
      endpointResponded = false;
      return step();
    }

    const endpoint = candidates[epIdx];
    const profile = profiles[profIdx++];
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
        endpointResponded = true;
        const token = String((hs && hs.js && hs.js.token) || portal.lastToken || '').trim();
        if (!token) {
          lastError = new Error('Portal returned empty token');
          return step();
        }
        cand.lastToken = token;

        const metrics = encodeURIComponent(JSON.stringify({
          mac: mac,
          sn: serialNumber,
          type: 'STB',
          model: profile.model,
          uid: '',
          random: crypto.randomBytes(8).toString('hex'),
        }));
        const profUrl =
          endpoint + '?type=stb&action=get_profile&hd=1&ver=' + encodeURIComponent(profile.imageDescription) +
          '&num_banks=2&sn=' + encodeURIComponent(serialNumber) + '&stb_type=' + profile.model +
          '&image_version=' + profile.imageVersion + '&video_out=hdmi&device_id=' + encodeURIComponent(deviceId) +
          '&device_id2=' + encodeURIComponent(deriveDeviceId(mac, '_2')) + '&signature=&auth_second_step=1' +
          '&hw_version=' + profile.hwVersion + '&not_valid_token=0&client_type=STB&hw_version_2=' + profile.hwVersion +
          '&timestamp=' + Math.floor(Date.now() / 1000) + '&api_signature=' + profile.apiSignature +
          '&metrics=' + metrics + '&JsHttpRequest=1-xml';

        return fetchJson(profUrl, buildPortalHeaders(cand, token))
          .then(function (profResp) {
            const profJs = (profResp && profResp.js && typeof profResp.js === 'object') ? profResp.js : {};
            const wt = Number(profJs.watchdog_timeout || 25);
            const watchdogTimeoutSec = (isFinite(wt) && wt >= 10 && wt <= 180) ? Math.round(wt) : 25;
            const hasData = Boolean(profJs.id || profJs.mac || profJs.watchdog_timeout || profJs.status === 0 || profJs.status === '0' || profJs.status === 1 || profJs.status === '1');
            const detected = (hasData && !profJs.msg && detectHintedModel(profJs)) || profile.model;
            cand.stbModel = detected;
            const resObj = { portal: cand, endpointUrl: endpoint, token: token, stbModel: detected, watchdogTimeoutSec: watchdogTimeoutSec };
            if (hasData && !profJs.msg) {
              return resObj;
            }
            if (!fallbackResult) fallbackResult = resObj;
            return step();
          })
          .catch(function () {
            if (!fallbackResult) {
              fallbackResult = { portal: cand, endpointUrl: endpoint, token: token, stbModel: profile.model, watchdogTimeoutSec: 25 };
            }
            return step();
          });
      })
      .catch(function (err) {
        lastError = err || lastError;
        if (!endpointResponded && /ENOTFOUND|ECONNREFUSED|timed out|HTTP 404|HTTP 405|Unexpected token/i.test(String(lastError.message || lastError))) {
          profIdx = profiles.length;
        }
        return step();
      });
  }

  return step();
}

function revertToTsIfLivePlay(rawUrl) {
  if (rawUrl.toLowerCase().indexOf('/play/live.php') === -1) return rawUrl;
  const qIdx = rawUrl.indexOf('?');
  if (qIdx < 0) return rawUrl;
  const base = rawUrl.slice(0, qIdx);
  const query = rawUrl.slice(qIdx + 1);
  let changed = false;
  const rebuilt = query.split('&').filter(Boolean).map(function (seg) {
    const eq = seg.indexOf('=');
    const k = eq >= 0 ? seg.slice(0, eq) : seg;
    const v = eq >= 0 ? seg.slice(eq + 1) : '';
    if (k.toLowerCase() === 'extension' && (v.toLowerCase() === 'm3u8' || v.toLowerCase() === 'hls')) {
      changed = true;
      return k + '=ts';
    }
    return seg;
  });
  return changed ? base + '?' + rebuilt.join('&') : rawUrl;
}

function isValidM3u8(text) {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').trim();
  return /^#EXTM3U/i.test(cleaned) || /#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF|#EXTINF:/i.test(cleaned);
}

function createStreamLink(portal, mediaType, cmd, seriesNumber, streamId, preferM3u8) {
  function attempt(p) {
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
  }

  const ready = portal.lastToken && portal.endpointUrl
    ? Promise.resolve({ portal: portal })
    : authenticatePortal(portal);

  return ready.then(function (auth) {
    return attempt(auth.portal).catch(function (firstErr) {
      return authenticatePortal(auth.portal).then(function (refreshed) {
        return attempt(refreshed.portal);
      }).catch(function () {
        const stripped = cleanCmd(cmd);
        if (/^https?:\/\//i.test(stripped) && stripped.indexOf('localhost/ch/') === -1) {
          const fallbackUrl = mediaType === 'itv'
            ? repairPlayUrl(stripped, auth.portal.macAddress, streamId || '', Boolean(preferM3u8))
            : stripped;
          return { url: fallbackUrl, portal: auth.portal };
        }
        throw firstErr;
      });
    });
  });
}

function buildHlsCandidates(rawUrl) {
  const out = [];
  const seen = {};
  function push(url, strategy) {
    if (!seen[url]) {
      seen[url] = true;
      out.push({ url: url, strategy: strategy });
    }
  }
  push(rawUrl, 'original');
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

  ['extension', 'output', 'format', 'type', 'container', 'mode', 'protocol'].forEach(function (k) {
    const hasKey = pairs.some(function (seg) {
      const eq = seg.indexOf('=');
      return (eq >= 0 ? seg.slice(0, eq) : seg).toLowerCase() === k;
    });
    if (hasKey) {
      const vals = (k === 'type' || k === 'mode' || k === 'protocol') ? ['hls', 'm3u8'] : ['m3u8', 'hls'];
      vals.forEach(function (v) { push(setParam(k, v), 'replace:' + k + '=' + v); });
    }
  });
  if (/\.ts$/i.test(basePath)) {
    push(basePath.replace(/\.ts$/i, '.m3u8') + (query ? '?' + query : ''), 'path:.ts->.m3u8');
  } else if (!/\.m3u8?$/i.test(basePath) && basePath.charAt(basePath.length - 1) !== '/' && !/\.php$/i.test(basePath)) {
    push(basePath + '.m3u8' + (query ? '?' + query : ''), 'path:+.m3u8');
  }
  [['extension', 'm3u8'], ['output', 'm3u8'], ['format', 'm3u8'], ['type', 'hls']].forEach(function (kv) {
    push(setParam(kv[0], kv[1]), 'append:' + kv[0] + '=' + kv[1]);
  });
  return out;
}

function probeStreamKind(targetUrl, headers) {
  return rawRequest(targetUrl, headers, 6500, 5).then(function (out) {
    return new Promise(function (resolve) {
      if (out.res.statusCode < 200 || out.res.statusCode >= 300) {
        out.res.resume();
        return resolve({ kind: 'invalid', finalUrl: out.finalUrl });
      }
      const chunks = [];
      let total = 0;
      let done = false;
      function finish(kind) {
        if (done) return;
        done = true;
        clearTimeout(t);
        try { out.res.destroy(); } catch (_e) {}
        resolve({ kind: kind, finalUrl: out.finalUrl });
      }
      function classify() {
        const buf = total > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
        if (buf.length > 0 && buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47)) {
          return 'mpegts';
        }
        const txt = buf.slice(0, 1024).toString('utf8').replace(/^\uFEFF/, '').trim();
        if (/^#EXTM3U|#EXT-X-STREAM-INF|#EXT-X-TARGETDURATION|#EXTINF:/i.test(txt)) {
          return 'hls';
        }
        if (/^<!doctype|^<html|^\{/i.test(txt)) return 'invalid';
        return 'unknown';
      }
      const t = setTimeout(function () {
        finish(classify());
      }, 4500);

      out.res.on('data', function (chunk) {
        chunks.push(chunk);
        total += chunk.length;
        const k = classify();
        if (k === 'hls' || k === 'mpegts' || k === 'invalid' || total >= 2048) {
          finish(k);
        }
      });
      out.res.on('end', function () {
        finish(classify());
      });
      out.res.on('error', function () {
        finish('invalid');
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
    return Promise.resolve({ url: rawUrl, streamKind: isHls ? 'hls' : mediaType === 'itv' ? 'mpegts' : 'file', strategy: isHls ? 'direct-m3u8' : 'direct-ts' });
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
  candidates = candidates.slice(0, 7);
  let idx = 0;
  let confirmedTsUrl = null;
  function next() {
    if (idx >= candidates.length) {
      return Promise.resolve({
        url: confirmedTsUrl || revertToTsIfLivePlay(rawUrl),
        streamKind: 'mpegts',
        strategy: 'fallback-mpegts',
      });
    }
    const c = candidates[idx++];
    return probeStreamKind(c.url, headers).then(function (r) {
      if (r.kind === 'hls') {
        hostStrategyCache.set(origin, c.strategy);
        return { url: r.finalUrl, streamKind: 'hls', strategy: c.strategy };
      }
      if (r.kind === 'mpegts' && !confirmedTsUrl) confirmedTsUrl = r.finalUrl;
      return next();
    });
  }
  return next();
}

function rewriteM3u8(text, baseUrl, subPrefix, segPrefix) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let expectVariant = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) { out.push(lines[i]); continue; }
    if (trimmed.charAt(0) === '#') {
      if (/^#EXT-X-STREAM-INF/i.test(trimmed)) expectVariant = true;
      out.push(trimmed.replace(/URI="([^"]+)"/g, function (_m, rawUri) {
        const abs = urlMod.resolve(baseUrl, rawUri);
        return 'URI="' + (/\.m3u8?(\?|$)/i.test(abs) ? subPrefix : segPrefix) + encodeURIComponent(abs) + '"';
      }));
    } else {
      const abs = urlMod.resolve(baseUrl, trimmed);
      const isPl = expectVariant || /\.m3u8?(\?|$)/i.test(abs);
      expectVariant = false;
      out.push((isPl ? subPrefix : segPrefix) + encodeURIComponent(abs));
    }
  }
  return out.join('\n');
}

function refreshSessionLink(session) {
  if (Date.now() - session.lastRefreshedAt < LINK_REFRESH_COOLDOWN_MS) {
    return Promise.resolve(false);
  }
  return createStreamLink(session.portal, session.mediaType, session.cmd, session.seriesNumber, session.streamId, session.hlsMode)
    .then(function (linkRes) {
      return resolveBestStream(linkRes.url, linkRes.portal, session.mediaType, session.hlsMode).then(function (best) {
        session.portal = linkRes.portal;
        session.upstreamUrl = best.url;
        session.streamKind = best.streamKind;
        session.lastRefreshedAt = Date.now();
        return true;
      });
    })
    .catch(function () { return false; });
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

let httpServerListening = false;
const startReadyCallbacks = [];

function startProxyServer(onReady) {
  if (httpServer) {
    if (httpServerListening) {
      if (typeof onReady === 'function') onReady();
    } else if (typeof onReady === 'function') {
      startReadyCallbacks.push(onReady);
    }
    return;
  }
  if (typeof onReady === 'function') startReadyCallbacks.push(onReady);

  function flushReady() {
    httpServerListening = true;
    while (startReadyCallbacks.length > 0) {
      const cb = startReadyCallbacks.shift();
      try { if (typeof cb === 'function') cb(); } catch (_e) {}
    }
  }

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
        .then(function (b) {
          if (!b || !b.portal) throw new Error('Missing portal configuration');
          return authenticatePortal(b.portal);
        })
        .then(function (r) { sendJson(res, 200, r); })
        .catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    if (pathname === '/api/stalker/categories' && req.method === 'POST') {
      return readJsonBody(req).then(function (b) {
        if (!b || !b.portal) throw new Error('Missing portal configuration');
        const portal = b.portal;
        const mediaType = b.mediaType || 'itv';
        const action = mediaType === 'itv' ? 'get_genres' : 'get_categories';
        function load(p) {
          return fetchJson(p.endpointUrl + '?type=' + mediaType + '&action=' + action + '&JsHttpRequest=1-xml', buildPortalHeaders(p, p.lastToken))
            .then(function (json) { return { json: json, portal: p }; });
        }
        const ready = portal.lastToken && portal.endpointUrl ? Promise.resolve({ portal: portal }) : authenticatePortal(portal);
        return ready
          .then(function (auth) {
            return load(auth.portal).catch(function () {
              return authenticatePortal(auth.portal).then(function (r) { return load(r.portal); });
            });
          })
          .then(function (out) {
            const list = Array.isArray(out.json.js) ? out.json.js : [];
            const cats = [{ id: '*', title: mediaType === 'itv' ? 'All Channels' : mediaType === 'vod' ? 'All Movies' : 'All Shows', mediaType: mediaType, isAllCategory: true }];
            list.forEach(function (row) {
              if (row && row.id && row.title && row.id !== '*') {
                cats.push({ id: String(row.id), title: String(row.title), mediaType: mediaType });
              }
            });
            sendJson(res, 200, { categories: cats, portal: out.portal });
          });
      }).catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    if (pathname === '/api/stalker/list' && req.method === 'POST') {
      return readJsonBody(req).then(function (b) {
        if (!b || !b.portal) throw new Error('Missing portal configuration');
        const portal = b.portal;
        const mediaType = b.mediaType || 'itv';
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

        function load(p) {
          return fetchJson(p.endpointUrl + '?' + qp.join('&'), buildPortalHeaders(p, p.lastToken))
            .then(function (json) { return { json: json, portal: p }; });
        }
        const ready = portal.lastToken && portal.endpointUrl ? Promise.resolve({ portal: portal }) : authenticatePortal(portal);
        return ready
          .then(function (auth) {
            return load(auth.portal).catch(function () {
              return authenticatePortal(auth.portal).then(function (r) { return load(r.portal); });
            });
          })
          .then(function (out) {
            const p = out.portal;
            const js = (out.json && out.json.js) || {};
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
      }).catch(function (e) { sendJson(res, 400, { error: e.message }); });
    }

    if (pathname === '/api/stalker/resolve' && req.method === 'POST') {
      return readJsonBody(req).then(function (b) {
        if (!b || !b.portal || !b.cmd) throw new Error('Missing portal or stream command');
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
              watchdogTimer: null,
            };
            if (stalkerhek) {
              session.watchdogTimer = setInterval(function () {
                const p = session.portal;
                if (!p || !p.endpointUrl || !p.lastToken) return;
                const u = p.endpointUrl + '?action=get_events&event_active_id=0&init=0&type=watchdog&cur_play_type=1&JsHttpRequest=1-xml';
                rawRequest(u, buildPortalHeaders(p, p.lastToken), 6000, 2)
                  .then(function (o) { o.res.resume(); })
                  .catch(function () {});
              }, 25000);
            }
            sessions.set(sid, session);
            const playPath = best.streamKind === 'hls'
              ? '/api/stalkerhek/live/' + sid + '/index.m3u8'
              : best.streamKind === 'file'
                ? '/api/stalkerhek/live/' + sid + '/stream.mp4'
                : '/api/stalkerhek/live/' + sid + '/stream.ts';
            sendJson(res, 200, {
              sessionId: sid,
              playUrl: playPath,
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

    function buildTargetMediaHeaders(session, targetUrl, rangeHeader) {
      let samePortalHost = true;
      try {
        const portalHost = urlMod.parse(session.portal.endpointUrl || session.portal.portalUrl || '').hostname;
        const targetHost = urlMod.parse(targetUrl || '').hostname;
        if (portalHost && targetHost) {
          samePortalHost = sameRootDomain(portalHost, targetHost);
        }
      } catch (_e) {
        samePortalHost = false;
      }
      const hdrs = samePortalHost
        ? buildPortalHeaders(session.portal, session.portal.lastToken)
        : {
            'User-Agent': getStbProfile(session.portal.stbModel).userAgent,
            Accept: '*/*',
            'Accept-Encoding': 'identity',
          };
      if (rangeHeader) hdrs.Range = rangeHeader;
      return hdrs;
    }

    const m3uMatch = pathname.match(/^\/api\/stalkerhek\/live\/([^/]+)\/(index\.m3u8|sub)$/);
    if (m3uMatch) {
      const s = sessions.get(m3uMatch[1]);
      if (!s) { res.writeHead(404); return res.end('Session expired'); }
      const isIndex = m3uMatch[2] === 'index.m3u8';
      const target = isIndex ? s.upstreamUrl : String(parsed.query.url || '');
      if (!target) { res.writeHead(400); return res.end('Missing url'); }
      return fetchText(target, buildTargetMediaHeaders(s, target, null), 20000)
        .then(function (out) {
          if ((out.status < 200 || out.status >= 300 || !isValidM3u8(out.text)) && isIndex) {
            return refreshSessionLink(s).then(function (ok) {
              if (!ok) return out;
              return fetchText(s.upstreamUrl, buildTargetMediaHeaders(s, s.upstreamUrl, null), 20000);
            });
          }
          return out;
        })
        .then(function (out) {
          if (out.status < 200 || out.status >= 300 || !isValidM3u8(out.text)) {
            res.writeHead(out.status >= 400 ? out.status : 502);
            return res.end('Invalid playlist');
          }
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
        })
        .catch(function (e) { if (!res.headersSent) { res.writeHead(502); res.end(e.message); } });
    }

    const segMatch = pathname.match(/^\/api\/stalkerhek\/live\/([^/]+)\/(seg|stream\.ts|stream\.mp4)$/);
    if (segMatch) {
      const s = sessions.get(segMatch[1]);
      if (!s) { res.writeHead(404); return res.end('Session expired'); }
      const forceSession = segMatch[2] !== 'seg';
      const target = forceSession ? s.upstreamUrl : String(parsed.query.url || '');
      if (!target) { res.writeHead(400); return res.end('Missing url'); }
      function openMedia(u) {
        return rawRequest(u, buildTargetMediaHeaders(s, u, req.headers.range), 30000, 5);
      }
      return openMedia(target)
        .then(function (out) {
          if (forceSession && (out.res.statusCode === 401 || out.res.statusCode === 403 || out.res.statusCode === 404 || out.res.statusCode === 410)) {
            out.res.resume();
            return refreshSessionLink(s).then(function (ok) {
              return ok ? openMedia(s.upstreamUrl) : out;
            });
          }
          return out;
        })
        .then(function (out) {
          s.lastRefreshedAt = Date.now();
          const respHeaders = { 'Access-Control-Allow-Origin': '*' };
          ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach(function (k) {
            if (out.res.headers[k]) respHeaders[k] = out.res.headers[k];
          });
          res.writeHead(out.res.statusCode || 200, respHeaders);
          out.res.on('error', function () {
            if (!res.headersSent) { res.writeHead(502); res.end(); }
            else { res.destroy(); }
          });
          res.on('close', function () {
            if (!(res.writableEnded || res.finished)) out.res.destroy();
          });
          out.res.pipe(res);
        })
        .catch(function (e) { if (!res.headersSent) { res.writeHead(502); res.end(e.message); } });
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
          out.res.on('error', function () { res.destroy(); });
          out.res.pipe(res);
        })
        .catch(function () { if (!res.headersSent) { res.writeHead(404); res.end(); } });
    }

    // --- Matches Tab API & Proxy Routes (fabor-tv.to/fabor5/) ---
    if (pathname === '/api/matches' && req.method === 'GET') {
      const mode = String((parsed.query && parsed.query.mode) || '');
      return fetchMatchesBoard()
        .then(function (data) {
          if (mode === 'bein_ar') {
            return annotateBeinMatchesWebOs(data.matches || []).then(function (annotated) {
              return { matches: annotated, fetchedAt: data.fetchedAt };
            });
          }
          return data;
        })
        .then(function (data) { sendJson(res, 200, data); })
        .catch(function (e) { sendJson(res, 502, { error: e.message || 'Failed to load matches' }); });
    }

    if (pathname === '/api/matches/bein-schedule' && req.method === 'GET') {
      const force = parsed.query && (parsed.query.refresh === '1' || parsed.query.refresh === 'true');
      return getBeinScheduleWebOs(force)
        .then(function (data) { sendJson(res, 200, data); })
        .catch(function (e) { sendJson(res, 502, { error: e.message || 'Failed to load beIN schedule' }); });
    }

    if (pathname === '/api/matches/resolve' && req.method === 'POST') {
      return readJsonBody(req)
        .then(function (b) {
          if (!b || !b.watchUrl) throw new Error('Missing watchUrl');
          return resolveMatchStreamsWebOs(String(b.watchUrl), String(b.externalMatchId || ''), String(b.matchCardId || ''));
        })
        .then(function (result) { sendJson(res, 200, result); })
        .catch(function (e) { sendJson(res, 400, { error: e.message || 'Failed to resolve match streams' }); });
    }

    const mDel = pathname.match(/^\/api\/matches\/session\/([^/]+)$/);
    if (mDel && req.method === 'DELETE') {
      const removed = matchSessions.delete(mDel[1]);
      return sendJson(res, 200, { ok: removed });
    }

    const mPl = pathname.match(/^\/api\/matches\/proxy\/([^/]+)\/(\d+)\/(index\.m3u8|sub)$/);
    if (mPl) {
      const sid = mPl[1];
      const sIdx = Number(mPl[2] || 0);
      const isIdx = mPl[3] === 'index.m3u8';
      const ms = matchSessions.get(sid);
      const srv = ms && ms.servers[sIdx];
      if (!ms || !srv) { res.writeHead(404); return res.end('Match session expired'); }
      const origin = 'http://127.0.0.1:' + PROXY_PORT;
      const subPre = origin + '/api/matches/proxy/' + sid + '/' + sIdx + '/sub?url=';
      const segPre = origin + '/api/matches/proxy/' + sid + '/' + sIdx + '/seg?url=';
      const hdrs = {
        'User-Agent': MATCHES_UA,
        Referer: srv.referer,
        Origin: srv.origin,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
      };
      if (isIdx) {
        const candidates = [srv.streamUrl].concat(srv.fallbackUrls || []);
        const requested = parsed.query.u != null ? Number(parsed.query.u) : -1;
        const ordered = (requested >= 0 && requested < candidates.length)
          ? [candidates[requested]].concat(candidates.filter(function (_u, i) { return i !== requested; }))
          : candidates;
        let ci = 0;
        let lastCode = 502;
        const tryNext = function () {
          if (ci >= ordered.length) { res.writeHead(lastCode >= 400 ? lastCode : 502); return res.end('Match server unavailable'); }
          const u = ordered[ci++];
          return fetchText(u, hdrs, 12000).then(function (out) {
            lastCode = out.status;
            if (out.status < 200 || out.status >= 300 || !isValidM3u8(out.text)) return tryNext();
            ms.lastUsedAt = Date.now();
            res.writeHead(200, {
              'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
              'Cache-Control': 'no-store',
              'Access-Control-Allow-Origin': '*',
            });
            res.end(rewriteM3u8(out.text, out.finalUrl, subPre, segPre));
          }).catch(tryNext);
        };
        return tryNext();
      } else {
        const t = String(parsed.query.url || '');
        if (!t) { res.writeHead(400); return res.end('Missing url'); }
        return fetchText(t, hdrs, 15000).then(function (out) {
          if (out.status < 200 || out.status >= 300 || !isValidM3u8(out.text)) {
            res.writeHead(out.status >= 400 ? out.status : 502); return res.end('Invalid sub-playlist');
          }
          ms.lastUsedAt = Date.now();
          res.writeHead(200, {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(rewriteM3u8(out.text, out.finalUrl, subPre, segPre));
        }).catch(function (e) { if (!res.headersSent) { res.writeHead(502); res.end(e.message); } });
      }
    }

    const mSeg = pathname.match(/^\/api\/matches\/proxy\/([^/]+)\/(\d+)\/seg$/);
    if (mSeg) {
      const sid = mSeg[1];
      const sIdx = Number(mSeg[2] || 0);
      const ms = matchSessions.get(sid);
      const srv = ms && ms.servers[sIdx];
      if (!ms || !srv) { res.writeHead(404); return res.end('Match session expired'); }
      const t = String(parsed.query.url || '');
      if (!t) { res.writeHead(400); return res.end('Missing url'); }
      const hdrs = {
        'User-Agent': MATCHES_UA,
        Referer: srv.referer,
        Origin: srv.origin,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
      };
      if (req.headers.range) hdrs.Range = req.headers.range;
      return rawRequest(t, hdrs, 25000, 5).then(function (out) {
        ms.lastUsedAt = Date.now();
        const rh = { 'Access-Control-Allow-Origin': '*' };
        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach(function (k) {
          if (out.res.headers[k]) rh[k] = out.res.headers[k];
        });
        res.writeHead(out.res.statusCode || 200, rh);
        out.res.on('error', function () {
          if (!res.headersSent) { res.writeHead(502); res.end(); }
          else { res.destroy(); }
        });
        res.on('close', function () { if (!(res.writableEnded || res.finished)) out.res.destroy(); });
        out.res.pipe(res);
      }).catch(function (e) { if (!res.headersSent) { res.writeHead(502); res.end(e.message); } });
    }

    if (pathname === '/api/matches/image') {
      const t = String(parsed.query.url || '');
      if (!t) { res.writeHead(400); return res.end(); }
      const hdrs = {
        'User-Agent': MATCHES_UA,
        Referer: t.indexOf('siretv.net') !== -1 ? 'https://siretv.net/' : MATCHES_ORIGIN,
      };
      return rawRequest(t, hdrs, 8000, 3).then(function (out) {
        const ct = String(out.res.headers['content-type'] || '');
        if (ct && ct.indexOf('image/') !== 0) {
          out.res.resume(); res.writeHead(415); return res.end();
        }
        res.writeHead(out.res.statusCode || 200, {
          'Content-Type': ct || 'image/png',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=86400',
        });
        out.res.on('error', function () { res.destroy(); });
        res.on('close', function () { if (!(res.writableEnded || res.finished)) out.res.destroy(); });
        out.res.pipe(res);
      }).catch(function () { if (!res.headersSent) { res.writeHead(404); res.end(); } });
    }

    res.writeHead(404);
    res.end('Not found');
  });

  httpServer.on('error', function (err) {
    // Port already bound by existing service instance — still signal ready
    if (err && err.code === 'EADDRINUSE') {
      flushReady();
    }
  });

  httpServer.listen(PROXY_PORT, '127.0.0.1', function () {
    flushReady();
  });
}

// --- Zero-dependency Matches Engine (fabor-tv.to/fabor5/ + siretv fallback) ---
const MATCHES_URL = 'https://fabor-tv.to/fabor5/';
const MATCHES_ORIGIN = 'https://fabor-tv.to/';
const MATCHES_BOARD_API = 'https://siretv.net/api/board';
const MATCHES_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const DEFAULT_MATCH_DOMAINS = [
  'https://jqyjghfms1mu8zcd1.livekooravip.com/',
  'https://912ac5c8a38e08cd2.livekooravip.com/',
  'https://65ddcb63cafd3.livekooravip.com/',
];
const matchSessions = new Map();

function cleanMatchText(raw) {
  return String(raw || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#039;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&#8211;|&ndash;/gi, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMatchImg(raw) {
  const t = String(raw || '').trim();
  if (!t) return '';
  if (t.indexOf('//') === 0) return 'https:' + t;
  if (t.charAt(0) === '/') {
    const o = t.toLowerCase().indexOf('/uploads/teams/') === 0 ? 'https://siretv.net' : 'https://fabor-tv.to';
    return o + t;
  }
  return t;
}

function extractMatchLogo(html) {
  if (!html) return '';
  const ds = (html.match(/<img[^>]+?data-src=["']([^"']+)["']/i) || [])[1] || '';
  const sr = (html.match(/<img[^>]+?src=["']([^"']+)["']/i) || [])[1] || '';
  const fb = (html.match(/<img[^>]+?(?:data-src|src)=["']([^"']+)["']/i) || [])[1] || '';
  const chosen = (ds && ds.toLowerCase().indexOf('data:image/gif') !== 0)
    ? ds
    : (sr && sr.toLowerCase().indexOf('data:image/gif') !== 0) ? sr : fb;
  return normalizeMatchImg(chosen);
}

function extractExtMatchId(u) {
  if (!u) return null;
  const q = u.match(/[?&](?:m|match)=(\d+)/);
  if (q && q[1]) return q[1];
  const p = u.match(/\/(\d+)\/?(?:\?.*)?$/);
  return (p && p[1]) ? p[1] : null;
}

function parseMatchEpoch(rawIso) {
  const clean = String(rawIso || '').trim();
  if (!clean) return 0;
  let iso = clean.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, '$1T$2');
  iso = iso.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(iso);
  return (isFinite(ms) && ms > 0) ? ms : 0;
}

function formatHHMM(epochMs, rawText) {
  if (epochMs > 0) {
    const d = new Date(epochMs);
    if (!isNaN(d.getTime())) {
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    }
  }
  const clean = String(rawText || '').trim();
  const m12 = clean.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
  if (m12) {
    let h = Number(m12[1]);
    const pm = m12[3].toLowerCase() === 'pm';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
    return ('0' + h).slice(-2) + ':' + m12[2];
  }
  return clean || 'TBD';
}

function parseMatchesHtml(html) {
  if (!html) return [];
  const parts = html.split('<div class="AY_Match');
  if (parts.length > 1) {
    const out = [];
    const seen = {};
    for (let i = 1; i < parts.length; i++) {
      const block = '<div class="AY_Match' + parts[i].split('<div class="AYa')[0];
      const hm = block.match(/<div class="AY_Match([^"]*)"([^>]*)>/);
      const clsStr = ((hm && hm[1]) || '').toLowerCase();
      const cls = {};
      clsStr.split(/\s+/).forEach(function (c) { if (c) cls[c] = true; });
      const attrs = (hm && hm[2]) || '';
      const idAttr = (attrs.match(/id="([^"]+)"/) || [])[1] || '';
      const startAttr = (attrs.match(/data-start="([^"]+)"/) || [])[1] || '';
      const tm1 = (block.match(/<div class=['"]MT_Team TM1['"]>([\s\S]*?)<div class=["']MT_Data["']>/) || [])[1] || '';
      const tm2 = (block.match(/<div class=['"]MT_Team TM2['"]>([\s\S]*?)(?:<div class=["']MT_Info["']|<a\s+href=)/) || [])[1] || '';
      const db = (block.match(/<div class=["']MT_Data["']>([\s\S]*?)<div class=['"]MT_Team TM2['"]>/) || [])[1] || '';
      const homeLogo = extractMatchLogo(tm1);
      const awayLogo = extractMatchLogo(tm2);
      const homeName = cleanMatchText((tm1.match(/<div class=['"]TM_Name['"]>([\s\S]*?)<\/div>/) || [])[1] || '');
      const awayName = cleanMatchText((tm2.match(/<div class=['"]TM_Name['"]>([\s\S]*?)<\/div>/) || [])[1] || '');
      const rawStat = cleanMatchText((db.match(/<div class=['"]MT_Stat['"]>([\s\S]*?)<\/div>/) || [])[1] || '');
      const goals = [];
      db.replace(/<span class=["'][^"']*\bRS-goals\b[^"']*["']>([\s\S]*?)<\/span>/g, function (_m, g) {
        goals.push(cleanMatchText(g));
        return '';
      });
      const startIso = (db.match(/<span class=['"]MT_Time['"][^>]*data-start=["']([^"']+)["']/) || [])[1] || startAttr;
      const rawTime = cleanMatchText((db.match(/<span class=['"]MT_Time['"][^>]*>([\s\S]*?)<\/span>/) || [])[1] || '');
      let status = 'not_started';
      if (cls.finished || cls.ended || rawStat.indexOf('انتهت') !== -1 || rawStat.toUpperCase() === 'FT' || rawStat.indexOf('ملغاة') !== -1) {
        status = 'finished';
      } else if (cls.live || cls.started || cls['match-break'] || rawStat.indexOf('مباشر') !== -1 || rawStat.indexOf('جاري') !== -1 || rawStat.indexOf('الشوط') !== -1) {
        status = 'live';
      } else if (cls['comming-soon'] || cls['coming-soon'] || rawStat.indexOf('قريباً') !== -1 || rawStat.indexOf('قريبا') !== -1) {
        status = 'coming_soon';
      }
      const hmHref = block.match(/<a\s+href=["']([^"']+)["']([^>]*)>\s*<div class=['"]MT_Mask['"]>/);
      let watchUrl = ((hmHref && hmHref[1]) || '').trim();
      if (watchUrl && !/^https?:\/\//i.test(watchUrl)) watchUrl = 'https://fabor-tv.to/' + watchUrl.replace(/^\/+/, '');
      if (!watchUrl || (!homeLogo && !awayLogo && !homeName)) continue;
      const extId = extractExtMatchId(watchUrl) || '';
      const stableId = idAttr || extId || ('match_' + i + '_' + crypto.createHash('md5').update(watchUrl).digest('hex').slice(0, 8));
      if (seen[stableId]) continue;
      seen[stableId] = true;
      const startMs = parseMatchEpoch(startIso);
      out.push({
        id: stableId,
        externalMatchId: extId,
        homeName: homeName,
        awayName: awayName,
        homeLogo: homeLogo,
        awayLogo: awayLogo,
        homeScore: (goals[0] && goals[0] !== '-') ? goals[0] : null,
        awayScore: (goals[1] && goals[1] !== '-') ? goals[1] : null,
        rawTimeText: rawTime,
        startEpochMs: startMs,
        localTimeText: formatHHMM(startMs, rawTime),
        status: status,
        watchUrl: watchUrl,
        leagueName: '',
      });
    }
    if (out.length > 0) return out;
  }
  return [];
}

function fetchMatchesBoard() {
  return fetchText(MATCHES_URL, {
    'User-Agent': MATCHES_UA,
    Accept: 'text/html,application/xhtml+xml,*/*',
    Referer: MATCHES_ORIGIN,
    'Cache-Control': 'no-cache',
  }, 15000).then(function (r) {
    if (r.status < 200 || r.status >= 300) throw new Error('Match source returned HTTP ' + r.status);
    return { matches: parseMatchesHtml(r.text), fetchedAt: Date.now() };
  });
}

function xorDecodeB64(b64, key) {
  const raw = Buffer.from(b64, 'base64');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i] ^ key.charCodeAt(i % key.length);
  }
  return out.toString('utf8');
}

function buildMatchCandidateUrls(rawPath, secret, activeDomains, cfDomains, cfPools) {
  const sid = crypto.randomBytes(16).toString('hex');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  const nb = crypto.randomBytes(10);
  for (let i = 0; i < 10; i++) nonce += chars.charAt(nb[i] % chars.length);
  const ts = Math.floor(Date.now() / 1000);
  const path = String(rawPath || '').replace(/^\/+/, '');
  function signDirect(u) {
    if (/cloudfront\.net/i.test(u) && u.indexOf('/kooora/') !== -1) {
      const clean = u.split('?')[0];
      const parsed = urlMod.parse(clean);
      let tp = (parsed.pathname || '').split('/').filter(Boolean).join('/');
      if (/\.m3u8$/i.test(tp)) tp = tp.slice(0, -5);
      const tok = crypto.createHash('md5').update(tp + sid + secret).digest('hex');
      return clean + '?ts=' + ts + '&nonce=' + nonce + '&token=' + tok + '&sid=' + sid;
    }
    return u;
  }
  const cfw = path.match(/^(cfw\d+)\/(.+)$/);
  if (cfw && cfPools[cfw[1]] && cfPools[cfw[1]].length > 0) {
    const suf = cfw[2].replace(/^\/+/, '');
    return cfPools[cfw[1]].map(function (b) {
      return signDirect(b.replace(/\/+$/, '') + '/kooora/' + suf);
    });
  }
  if (/^https?:\/\//i.test(path)) return [signDirect(path)];
  let stripped = path;
  if (stripped.indexOf('kooora/') === 0) stripped = stripped.slice(7);
  if (stripped.indexOf('lc/') === 0) stripped = 'loco/' + stripped.slice(3);
  let useCf = false;
  let rw = path;
  const map = [
    ['nmx/', '_nmx'], ['adx/', '_adx'], ['tvv/', '_tvv'], ['ttd/', '_ttd'],
    ['am/', '_hlv'], ['tw/', '_hlv'], ['mx/', '_mux'], ['bg/', '_bg'],
    ['kc/', '_kc'], ['loco/', '_loco'], ['sc/', '_sc'],
  ];
  let matched = false;
  for (let i = 0; i < map.length; i++) {
    if (stripped.indexOf(map[i][0]) === 0) {
      rw = 'kooora/' + stripped.slice(map[i][0].length) + map[i][1];
      matched = true;
      break;
    }
  }
  if (!matched && stripped.indexOf('cf/') === 0) {
    useCf = true;
    rw = 'kooora/' + stripped.slice(3);
  }
  rw = rw.replace(/^\/+/, '').replace(/\.m3u8$/i, '');
  if (rw.indexOf('snrt/') === 0) {
    return activeDomains.map(function (d) { return d + rw; });
  }
  const tp = rw.indexOf('kooora/') === 0 ? rw : 'kooora/' + rw;
  const token = crypto.createHash('md5').update(tp + sid + secret).digest('hex');
  const doms = (useCf && cfDomains.length > 0) ? cfDomains.concat(activeDomains) : activeDomains;
  return doms.map(function (d) { return d + rw + '?ts=' + ts + '&nonce=' + nonce + '&token=' + token + '&sid=' + sid; });
}

function extractMatchServers(html, referer, origin) {
  const m0x = html.match(/var\s+_0x\s*=\s*["']([^"']+)["']/);
  const me = html.match(/var\s+_e\s*=\s*["']([^"']+)["']/);
  if (!m0x || !me) return [];
  const key = (html.match(/var\s+k\s*=\s*["']([^"']+)["']/) || [])[1] || 'k9f2m7x1';
  const cfg = JSON.parse(xorDecodeB64(m0x[1], key));
  const secret = Buffer.from(me[1], 'base64').toString('utf8');
  const active = (cfg.activeDomains || []).filter(Boolean).map(function (d) { return d.endsWith('/') ? d : d + '/'; });
  if (active.length === 0) DEFAULT_MATCH_DOMAINS.forEach(function (d) { active.push(d); });
  const cfDoms = (cfg.cfDomains || []).filter(Boolean).map(function (d) { return d.endsWith('/') ? d : d + '/'; });
  const cfPools = cfg.cfPools || {};
  const tabs = Array.isArray(cfg.tabs) ? cfg.tabs : [];
  const out = [];
  for (let i = 0; i < tabs.length; i++) {
    const t = tabs[i];
    if (!t) continue;
    const name = String(t.name || ('Server ' + (i + 1))).replace(/\[flag:[^\]]+\]/g, '').trim() || ('Server ' + (i + 1));
    const rp = String(t.mobile_path || t.path || '').trim();
    if (!rp) continue;
    const urls = buildMatchCandidateUrls(rp, secret, active, cfDoms, cfPools);
    if (urls.length === 0) continue;
    out.push({
      name: name,
      streamUrl: urls[0],
      fallbackUrls: urls.slice(1),
      referer: referer,
      origin: origin,
      isHls: urls[0].indexOf('/kooora/') !== -1 || /\.m3u8/i.test(urls[0]) || !/\.mp4/i.test(urls[0]),
    });
  }
  return out;
}

function resolveMatchWrapperUrl(watchUrl, html, extId) {
  if (html.indexOf('__playerSrc') !== -1) return null;
  const host = (html.match(/var\s+PLAYER_HOST\s*=\s*['"]([^'"]+)['"]/) || [])[1];
  if (!host) return null;
  const pid = (watchUrl.match(/[?&]p=([A-Za-z0-9]{1,32})/) || [])[1] || (html.match(/var\s+pid\s*=\s*['"]([^'"]+)['"]/) || [])[1] || '87351';
  const m = extId || extractExtMatchId(watchUrl);
  if (!m) return null;
  const pre = (html.match(/location\.replace\(\s*['"]https?:\/\/['"]\s*\+\s*PLAYER_HOST\s*\+\s*['"]([^'"]+)['"]/) || [])[1] || '/hard/2908c7d4425d';
  const mid = (html.match(/\+\s*pid\s*\+\s*['"]([^'"]+)['"]\s*(?:\+\s*encodeURIComponent|\))/) || [])[1] || '.html?match=';
  return 'https://' + host + pre + pid + mid + encodeURIComponent(m);
}

function extractMatchPlayerSrc(html, extId, baseUrl) {
  const cm = html.match(/__playerSrc\s*=\s*['"]([^'"]+)['"]\s*\+\s*encodeURIComponent\([^)]+\)\s*\+\s*['"]([^'"]+)['"]/);
  if (cm && extId) return urlMod.resolve(baseUrl, cm[1] + encodeURIComponent(extId) + cm[2]);
  const dm = html.match(/__playerSrc\s*=\s*['"](https?:\/\/[^'"]+)['"]/);
  if (dm && dm[1]) return dm[1];
  const re = /<iframe[^>]+src=["']([^"']+)["']/gi;
  let m;
  let first = null;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw || /^(about:|javascript:|data:)/i.test(raw)) continue;
    const abs = urlMod.resolve(baseUrl, raw);
    const l = abs.toLowerCase();
    if (l.indexOf('googlesyndication') !== -1 || l.indexOf('doubleclick') !== -1 || l.indexOf('facebook.com/plugins') !== -1) continue;
    if (!first) first = abs;
    if (l.indexOf('player') !== -1 || l.indexOf('siiir') !== -1 || l.indexOf('siretv') !== -1 || l.indexOf('embed') !== -1 || l.indexOf('?match=') !== -1 || l.indexOf('?m=') !== -1) {
      return abs;
    }
  }
  return first;
}

function originRef(u) {
  const p = urlMod.parse(u);
  const o = (p.protocol || 'https:') + '//' + (p.host || '');
  return { origin: o, referer: o + '/' };
}

function resolveMatchStreamsWebOs(watchUrl, externalMatchId, matchCardId) {
  let effective = /^https?:\/\//i.test(watchUrl) ? watchUrl : ('https://fabor-tv.to/' + watchUrl.replace(/^\/+/, ''));
  const fetchHtml = function (u, ref) {
    return fetchText(u, { 'User-Agent': MATCHES_UA, Accept: 'text/html,*/*', Referer: ref || MATCHES_URL }, 15000);
  };
  const preCheck = (matchCardId && effective.toLowerCase().indexOf('fabor-tv.to/matches/') !== -1)
    ? fetchMatchesBoard().then(function (b) {
        const hit = b.matches.filter(function (x) { return x.id === matchCardId; })[0];
        if (hit && hit.watchUrl && hit.watchUrl.toLowerCase().indexOf('fabor-tv.to/matches/') === -1) effective = hit.watchUrl;
      }).catch(function () {})
    : Promise.resolve();

  return preCheck
    .then(function () { return fetchHtml(effective, effective.indexOf('siretv.net') !== -1 ? 'https://siretv.net/' : MATCHES_URL); })
    .then(function (hop1) {
      const mId = extractExtMatchId(hop1.finalUrl) || extractExtMatchId(effective) || externalMatchId || null;
      const wu = resolveMatchWrapperUrl(hop1.finalUrl, hop1.text, mId);
      const nextP = wu && wu !== hop1.finalUrl
        ? fetchHtml(wu, hop1.finalUrl).then(function (h2) { return { url: h2.finalUrl, html: h2.text, mId: mId }; })
        : Promise.resolve({ url: hop1.finalUrl, html: hop1.text, mId: mId });
      return nextP;
    })
    .then(function (state) {
      const or = originRef(state.url);
      let servers = extractMatchServers(state.html, or.referer, or.origin);
      if (servers.length > 0) return { servers: servers, embedUrl: null, embedReferer: null };
      const pSrc = extractMatchPlayerSrc(state.html, state.mId, state.url);
      if (!pSrc) {
        const dm = state.html.match(/(https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/i);
        if (dm) {
          return {
            servers: [{ name: 'Server 1', streamUrl: dm[1], fallbackUrls: [], referer: or.referer, origin: or.origin, isHls: true }],
            embedUrl: null,
            embedReferer: null,
          };
        }
        return { servers: [], embedUrl: null, embedReferer: null, errorMessage: 'No live stream available.' };
      }
      if (/siiir\.online|playerv5|playervv5/i.test(pSrc)) {
        return { servers: [], embedUrl: pSrc, embedReferer: state.url };
      }
      return fetchHtml(pSrc, state.url).then(function (pp) {
        const por = originRef(pp.finalUrl);
        let srvs = extractMatchServers(pp.text, por.referer, por.origin);
        if (srvs.length === 0) {
          const dm = pp.text.match(/(https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/i);
          if (dm) srvs = [{ name: 'Server 1', streamUrl: dm[1], fallbackUrls: [], referer: por.referer, origin: por.origin, isHls: true }];
        }
        return { servers: srvs, embedUrl: pp.finalUrl, embedReferer: state.url };
      });
    })
    .then(function (res) {
      if (!res.servers || res.servers.length === 0) {
        return { servers: [], watchUrl: effective, embedUrl: res.embedUrl, embedReferer: res.embedReferer, errorMessage: res.errorMessage || null };
      }
      const sid = crypto.randomBytes(10).toString('hex');
      const proxied = res.servers.map(function (srv, idx) {
        return Object.assign({}, srv, { playUrl: '/api/matches/proxy/' + sid + '/' + idx + '/index.m3u8' });
      });
      matchSessions.set(sid, { id: sid, servers: proxied, lastUsedAt: Date.now() });
      return { sessionId: sid, servers: proxied, watchUrl: effective, embedUrl: res.embedUrl, embedReferer: res.embedReferer };
    })
    .catch(function (e) {
      return { servers: [], watchUrl: effective, errorMessage: e.message || 'Unable to resolve live servers.' };
    });
}

// --- Zero-dependency Bein Mode Arabic EPG Engine ---
const BEIN_YK_URL = 'https://www.yallakora.com/match-center';
const BEIN_EPG_URLS = [
  'https://epgshare01.online/epgshare01/epg_ripper_BEIN1.xml.gz',
  'https://raw.githubusercontent.com/epgshare01/share01/master/epg_ripper_BEIN1.xml.gz',
];
const BEIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
let beinCachedEntries = [];
let beinCachedFetchedAt = 0;
let beinCachedExpiresAt = 0;
let beinInflight = null;

function beinNormDigits(s) {
  return String(s || '')
    .replace(/٠/g, '0').replace(/١/g, '1').replace(/٢/g, '2').replace(/٣/g, '3').replace(/٤/g, '4')
    .replace(/٥/g, '5').replace(/٦/g, '6').replace(/٧/g, '7').replace(/٨/g, '8').replace(/٩/g, '9')
    .replace(/۰/g, '0').replace(/۱/g, '1').replace(/۲/g, '2').replace(/۳/g, '3').replace(/۴/g, '4')
    .replace(/۵/g, '5').replace(/۶/g, '6').replace(/۷/g, '7').replace(/۸/g, '8').replace(/۹/g, '9');
}

function beinNormTeam(raw) {
  if (!raw) return '';
  let s = String(raw).toLowerCase();
  if (typeof s.normalize === 'function') s = s.normalize('NFD');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = ch.charCodeAt(0);
    if (ch === 'أ' || ch === 'إ' || ch === 'آ' || ch === 'ٱ') out += 'ا';
    else if (ch === 'ى' || ch === 'ی') out += 'ي';
    else if (ch === 'ة') out += 'ه';
    else if (ch === 'ؤ') out += 'و';
    else if (ch === 'ئ') out += 'ي';
    else if (ch === 'ک') out += 'ك';
    else if (ch === 'ı') out += 'i';
    else if (ch === 'ø') out += 'o';
    else if (ch === 'ł') out += 'l';
    else if (ch === 'æ') out += 'ae';
    else if (ch === 'œ') out += 'oe';
    else if (ch === 'ß') out += 'ss';
    else if (ch === 'đ') out += 'd';
    else if (ch === 'ـ') continue;
    else if ((code >= 0x064b && code <= 0x065f) || code === 0x0670) continue;
    else if (code >= 0x0300 && code <= 0x036f) continue;
    else out += ch;
  }
  return out
    .replace(/[^a-z0-9\u0600-\u06ff\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:fc|cf|sc|ac|afc|sfc|as|ss|ssc|sv|vfb|vfl|rb|cd|ud|rcd|rc|sd|us|fsv|tsg|nk|fk|sk|bk)\s+/i, '')
    .replace(/\s+(?:fc|cf|sc|ac|afc|sfc|fk|sk|bk)$/i, '')
    .trim();
}

function beinStripAl(norm) {
  if (!norm) return '';
  return norm.split(' ').map(function (t) {
    return t.length > 3 && t.indexOf('ال') === 0 ? t.slice(2) : t;
  }).join(' ').trim();
}

const BEIN_ALIAS_GROUPS = [
  ['arsenal', ['أرسنال', 'ارسنال', 'arsenal']],
  ['liverpool', ['ليفربول', 'liverpool']],
  ['mancity', ['مانشستر سيتي', 'مان سيتي', 'manchester city', 'man city']],
  ['manutd', ['مانشستر يونايتد', 'مان يونايتد', 'manchester united', 'man utd']],
  ['chelsea', ['تشيلسي', 'تشلسي', 'chelsea']],
  ['tottenham', ['توتنهام', 'توتنهام هوتسبير', 'tottenham', 'spurs']],
  ['newcastle', ['نيوكاسل', 'newcastle', 'newcastle united']],
  ['astonvilla', ['أستون فيلا', 'استون فيلا', 'aston villa']],
  ['westham', ['وست هام', 'west ham', 'west ham united']],
  ['brighton', ['برايتون', 'brighton']],
  ['everton', ['إيفرتون', 'ايفرتون', 'everton']],
  ['realmadrid', ['ريال مدريد', 'real madrid']],
  ['barcelona', ['برشلونة', 'برشلونه', 'برسا', 'barcelona', 'barca']],
  ['atleticomadrid', ['أتلتيكو مدريد', 'اتلتيكو مدريد', 'أتلتيكو', 'atletico madrid', 'atletico']],
  ['sevilla', ['إشبيلية', 'اشبيلية', 'sevilla']],
  ['valencia', ['فالنسيا', 'valencia']],
  ['villarreal', ['فياريال', 'villarreal']],
  ['realsociedad', ['ريال سوسيداد', 'سوسيداد', 'real sociedad']],
  ['athleticbilbao', ['أتلتيك بيلباو', 'اتلتيك بيلباو', 'athletic bilbao']],
  ['realbetis', ['ريال بيتيس', 'بيتيس', 'real betis', 'betis']],
  ['girona', ['جيرونا', 'girona']],
  ['celta', ['سيلتا فيغو', 'سيلتا فيجو', 'سيلتا', 'celta vigo', 'celta']],
  ['alaves', ['ألافيس', 'الافيس', 'alaves', 'deportivo alaves']],
  ['elche', ['إلتشي', 'التشي', 'elche']],
  ['inter', ['إنتر ميلان', 'انتر ميلان', 'إنتر', 'انتر', 'inter milan', 'inter']],
  ['acmilan', ['أي سي ميلان', 'اي سي ميلان', 'ميلان', 'ac milan', 'milan']],
  ['juventus', ['يوفنتوس', 'يوفي', 'juventus', 'juve']],
  ['napoli', ['نابولي', 'napoli']],
  ['roma', ['روما', 'roma', 'as roma']],
  ['lazio', ['لاتسيو', 'lazio']],
  ['atalanta', ['أتالانتا', 'اتالانتا', 'atalanta']],
  ['fiorentina', ['فيورنتينا', 'fiorentina']],
  ['bayern', ['بايرن ميونخ', 'بايرن ميونيخ', 'بايرن', 'bayern', 'bayern munich']],
  ['dortmund', ['بروسيا دورتموند', 'بوروسيا دورتموند', 'دورتموند', 'dortmund', 'borussia dortmund']],
  ['leverkusen', ['باير ليفركوزن', 'ليفركوزن', 'leverkusen', 'bayer leverkusen']],
  ['leipzig', ['لايبزيغ', 'لايبزيج', 'rb leipzig', 'leipzig']],
  ['frankfurt', ['آينتراخت فرانكفورت', 'فرانكفورت', 'eintracht frankfurt', 'frankfurt']],
  ['psg', ['باريس سان جيرمان', 'باريس', 'psg', 'paris saint germain']],
  ['marseille', ['مارسيليا', 'marseille']],
  ['monaco', ['موناكو', 'monaco']],
  ['lyon', ['ليون', 'lyon']],
  ['ajax', ['أياكس', 'اياكس', 'ajax']],
  ['benfica', ['بنفيكا', 'benfica']],
  ['porto', ['بورتو', 'porto']],
  ['sportingcp', ['سبورتينغ لشبونة', 'سبورتنج لشبونة', 'sporting cp', 'sporting lisbon']],
  ['galatasaray', ['غلطة سراي', 'جالطة سراي', 'galatasaray']],
  ['fenerbahce', ['فنربخشة', 'فنربخشه', 'fenerbahce']],
  ['besiktas', ['بشكتاش', 'besiktas']],
  ['alhilal', ['الهلال', 'al hilal', 'hilal']],
  ['alnassr', ['النصر', 'al nassr', 'nassr']],
  ['alittihad', ['الاتحاد', 'al ittihad', 'ittihad']],
  ['alahly', ['الأهلي', 'الاهلي', 'al ahly', 'ahly']],
  ['zamalek', ['الزمالك', 'zamalek']],
  ['pyramids', ['بيراميدز', 'pyramids']],
  ['esperance', ['الترجي', 'esperance']],
  ['wydad', ['الوداد', 'wydad']],
  ['raja', ['الرجاء', 'raja']],
  ['alsadd', ['السد', 'al sadd']],
  ['alduhail', ['الدحيل', 'al duhail']],
  ['alain', ['العين', 'al ain']],
];
const BEIN_ALIASES = new Map();
BEIN_ALIAS_GROUPS.forEach(function (g) {
  g[1].forEach(function (n) {
    const k = beinStripAl(beinNormTeam(n));
    if (k) BEIN_ALIASES.set(k, g[0]);
  });
});
const BEIN_IGNORED_TOKENS = {
  fc: 1, sc: 1, cf: 1, afc: 1, ac: 1, club: 1, team: 1, de: 1, del: 1, el: 1, al: 1, la: 1, le: 1,
  'نادي': 1, 'فريق': 1, 'اتحاد': 1, 'اهلي': 1, 'سيتي': 1, 'يونايتد': 1, 'رياضي': 1, 'شباب': 1,
};

function beinJaroWinkler(s1, s2) {
  if (s1 === s2) return 1.0;
  if (!s1.length || !s2.length) return 0.0;
  const maxDist = Math.max(0, Math.floor(Math.max(s1.length, s2.length) / 2) - 1);
  const m1 = new Array(s1.length);
  const m2 = new Array(s2.length);
  let matches = 0;
  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - maxDist);
    const end = Math.min(i + maxDist + 1, s2.length);
    for (let j = start; j < end; j++) {
      if (m2[j]) continue;
      if (s1[i] === s2[j]) { m1[i] = true; m2[j] = true; matches++; break; }
    }
  }
  if (!matches) return 0.0;
  let trans = 0;
  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!m1[i]) continue;
    while (!m2[k]) k++;
    if (s1[i] !== s2[k]) trans++;
    k++;
  }
  const jaro = (matches / s1.length + matches / s2.length + (matches - trans / 2.0) / matches) / 3.0;
  let prefix = 0;
  const maxP = Math.min(4, Math.min(s1.length, s2.length));
  for (let i = 0; i < maxP; i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1.0 - jaro);
}

function beinSameTeam(a, b) {
  if (!a || !b) return false;
  const na = beinNormTeam(a);
  const nb = beinNormTeam(b);
  if (na && na === nb) return true;
  const aa = beinStripAl(na);
  const ab = beinStripAl(nb);
  if (aa && aa === ab) return true;
  const alA = BEIN_ALIASES.get(aa) || '';
  const alB = BEIN_ALIASES.get(ab) || '';
  if (alA && alB && alA === alB) return true;
  const tA = aa.split(/[\s\-_/]+/).filter(function (t) { return t.length >= 3 && !BEIN_IGNORED_TOKENS[t]; });
  const tB = ab.split(/[\s\-_/]+/).filter(function (t) { return t.length >= 3 && !BEIN_IGNORED_TOKENS[t]; });
  for (let i = 0; i < tA.length; i++) {
    for (let j = 0; j < tB.length; j++) {
      if (tA[i] === tB[j]) return true;
      if (tA[i].length >= 4 && tB[j].length >= 4) {
        if (tA[i].indexOf(tB[j]) >= 0 || tB[j].indexOf(tA[i]) >= 0) return true;
        if (beinJaroWinkler(tA[i], tB[j]) >= 0.82) return true;
      }
    }
  }
  return aa.length >= 4 && ab.length >= 4 && beinJaroWinkler(aa, ab) >= 0.82;
}

function beinScoreMatch(clicked, cand) {
  const hh = beinSameTeam(clicked.homeName, cand.homeName);
  const aa = beinSameTeam(clicked.awayName, cand.awayName);
  const ha = beinSameTeam(clicked.homeName, cand.awayName);
  const ah = beinSameTeam(clicked.awayName, cand.homeName);
  if ((hh && aa) || (ha && ah)) {
    let sc = 1000;
    if (clicked.startEpochMs > 0 && cand.startEpochMs > 0) {
      sc -= Math.min(300, Math.floor(Math.abs(clicked.startEpochMs - cand.startEpochMs) / 60000));
    }
    return sc;
  }
  if (hh || aa || ha || ah) {
    if (clicked.startEpochMs > 0 && cand.startEpochMs > 0) {
      const dm = Math.abs(clicked.startEpochMs - cand.startEpochMs) / 60000;
      if (dm <= 180) return 500 - Math.min(200, Math.floor(dm));
    } else {
      return 400;
    }
  }
  return 0;
}

function beinExtractCh(raw) {
  const n = beinNormDigits(raw).toLowerCase();
  if (n.indexOf('bein') < 0 && n.indexOf('بي ان') < 0 && n.indexOf('بي أن') < 0 && n.indexOf('بين') < 0) return 0;
  if (/xtra|extra|اكسترا|إكسترا|news|الاخبارية|max|ماكس|afc|nba|english|french|\ben\b|\bfr\b/.test(n)) return 0;
  const m = n.match(/(?:bein|بي\s*ا?ن|بي\s*أن|بين)[^\d]*([1-9])(?![0-9])/);
  if (m && m[1]) return Number(m[1]);
  const iso = n.match(/(?:^|[^\d])([1-9])(?![0-9])/);
  return iso && iso[1] ? Number(iso[1]) : 0;
}

function parseYallakoraWebOs(html, nowMs) {
  const out = [];
  const seen = new Set();
  let pos = 0;
  while (pos < html.length) {
    const mi = html.indexOf('liItem', pos);
    if (mi < 0) break;
    const ds = html.lastIndexOf('<div', mi);
    const dc = ds >= 0 ? html.indexOf('>', ds) : -1;
    if (ds < 0 || mi - ds > 160 || (dc >= 0 && dc < mi)) { pos = mi + 6; continue; }
    const nm = html.indexOf('liItem', mi + 6);
    const ea = html.indexOf('</a>', mi);
    const be = ea > mi && (nm < 0 || ea < nm) ? Math.min(html.length, ea + 16) : nm > mi ? nm : Math.min(html.length, mi + 2500);
    const blk = html.slice(ds, be);
    pos = Math.max(mi + 6, be);
    const cm = blk.match(/class="channel[^"]*">([^<]+)<\/div>/i);
    if (!cm) continue;
    const chNum = beinExtractCh(cm[1]);
    if (!chNum) continue;
    const am = blk.match(/class="teams\s+teamA"[^>]*>[\s\S]*?<p>([^<]+)<\/p>/i);
    const bm = blk.match(/class="teams\s+teamB"[^>]*>[\s\S]*?<p>([^<]+)<\/p>/i);
    const homeName = cleanMatchText(am ? am[1] : '');
    const awayName = cleanMatchText(bm ? bm[1] : '');
    if (homeName.length < 2 || awayName.length < 2) continue;
    const tm = blk.match(/class="time">([^<]+)<\/span>/i);
    let startMs = 0;
    if (tm && tm[1]) {
      const parts = beinNormDigits(tm[1]).trim().split(/[:：]/);
      if (parts.length === 2) {
        const h = Number(parts[0].trim());
        const m = Number(parts[1].trim());
        if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
          const d = new Date(nowMs);
          d.setUTCHours(h - 2, m, 0, 0);
          startMs = d.getTime();
        }
      }
    }
    const key = chNum + ':' + homeName + ':' + awayName;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      homeName: homeName,
      awayName: awayName,
      channelNumber: chNum,
      startEpochMs: startMs,
      stopEpochMs: startMs > 0 ? startMs + 115 * 60000 : 0,
      leagueName: '',
    });
  }
  return out;
}

function fetchBeinRawBuf(targetUrl, timeoutMs) {
  return rawRequest(targetUrl, { 'User-Agent': MATCHES_UA, Accept: '*/*' }, timeoutMs || 12000, 5).then(function (out) {
    return new Promise(function (resolve, reject) {
      if (out.res.statusCode < 200 || out.res.statusCode >= 300) return resolve(null);
      const chunks = [];
      out.res.on('data', function (c) { chunks.push(c); });
      out.res.on('end', function () { resolve(Buffer.concat(chunks)); });
      out.res.on('error', reject);
    });
  }).catch(function () { return null; });
}

function fetchBeinScheduleWebOs(nowMs) {
  return fetchBeinRawBuf(BEIN_YK_URL, 12000).then(function (buf) {
    if (buf) {
      const entries = parseYallakoraWebOs(buf.toString('utf8'), nowMs);
      if (entries.length > 0) return entries;
    }
    let chain = Promise.resolve([]);
    BEIN_EPG_URLS.forEach(function (epgUrl) {
      chain = chain.then(function (acc) {
        if (acc.length > 0) return acc;
        return fetchBeinRawBuf(epgUrl, 14000).then(function (gz) {
          if (!gz) return [];
          try {
            const xml = zlib.gunzipSync(gz).toString('utf8');
            const chMap = new Map();
            const chRe = /<channel\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/channel>/gi;
            let m;
            while ((m = chRe.exec(xml)) !== null) {
              const id = m[1];
              const body = m[2];
              if (id.toLowerCase().indexOf('bein') < 0) continue;
              const low = (id + ' ' + body).toLowerCase();
              if (/xtra|extra|news|afc|nba|_en|\.en|english|_fr|\.fr|french|_tr|\.tr|turk/.test(low)) continue;
              if (id.toLowerCase().indexOf('_ar') < 0 && !/[\u0600-\u06ff]/.test(body)) continue;
              const cn = beinExtractCh(id) || beinExtractCh(cleanMatchText(body));
              if (cn >= 1 && cn <= 9) chMap.set(id, cn);
            }
            const entries = [];
            const seen = new Set();
            const pRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
            while ((m = pRe.exec(xml)) !== null) {
              const attrs = m[1];
              const cm = attrs.match(/channel="([^"]+)"/i);
              const chNum = cm ? chMap.get(cm[1]) : 0;
              if (!chNum) continue;
              const tm = m[2].match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
              const title = cleanMatchText(tm ? tm[1] : '');
              if (/إعادة|تسجيل|ملخص|replay|rerun|highlights/i.test(title)) continue;
              const parts = title.split(/\s+(?:ضد|أمام|امام|vs\.?|v\.?|x)\s+|\s*×\s*/i);
              if (parts.length < 2) continue;
              const h = parts[0].trim();
              const a = parts[1].trim();
              if (h.length < 2 || a.length < 2) continue;
              const k = chNum + ':' + h + ':' + a;
              if (seen.has(k)) continue;
              seen.add(k);
              entries.push({ homeName: h, awayName: a, channelNumber: chNum, startEpochMs: nowMs, stopEpochMs: nowMs + 115 * 60000, rawTitle: title });
            }
            return entries;
          } catch (_e) {
            return [];
          }
        });
      });
    });
    return chain;
  });
}

function getBeinScheduleWebOs(forceRefresh) {
  const nowMs = Date.now();
  const expired = !beinCachedEntries.length || !beinCachedFetchedAt || (beinCachedExpiresAt > 0 && nowMs >= beinCachedExpiresAt) || (nowMs - beinCachedFetchedAt >= BEIN_CACHE_TTL_MS);
  if (!forceRefresh && !expired) {
    return Promise.resolve({ entries: beinCachedEntries, fetchedAt: beinCachedFetchedAt, expiresAt: beinCachedExpiresAt });
  }
  if (!beinInflight) {
    beinInflight = fetchBeinScheduleWebOs(nowMs).then(function (entries) {
      if (entries.length > 0) {
        beinCachedEntries = entries;
        beinCachedFetchedAt = Date.now();
        const exp = new Date(beinCachedFetchedAt);
        exp.setHours(3, 0, 0, 0);
        if (exp.getTime() <= beinCachedFetchedAt) exp.setDate(exp.getDate() + 1);
        beinCachedExpiresAt = exp.getTime();
      }
      beinInflight = null;
      return beinCachedEntries;
    }, function () {
      beinInflight = null;
      return beinCachedEntries;
    });
  }
  return beinInflight.then(function (entries) {
    return { entries: entries, fetchedAt: beinCachedFetchedAt, expiresAt: beinCachedExpiresAt };
  });
}

function annotateBeinMatchesWebOs(matches) {
  if (!matches || !matches.length) return Promise.resolve(matches || []);
  return getBeinScheduleWebOs(false).then(function (data) {
    const entries = data.entries || [];
    if (!entries.length) return matches;
    return matches.map(function (m) {
      let bestCh = 0;
      let bestScore = -1;
      for (let i = 0; i < entries.length; i++) {
        const sc = beinScoreMatch(m, entries[i]);
        if (sc > bestScore && sc >= 200) { bestScore = sc; bestCh = entries[i].channelNumber; }
      }
      if (!bestCh) return m;
      return Object.assign({}, m, { beinChannelNumber: bestCh, channelLabel: 'beIN SPORTS ' + bestCh });
    });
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
  matchSessions.forEach(function (ms, id) {
    if (now - ms.lastUsedAt > SESSION_TTL_MS) {
      matchSessions.delete(id);
    }
  });
}, 5 * 60 * 1000);

// Register as LG webOS Luna Service when webos-service module is present
try {
  const Service = require('webos-service');
  const service = new Service('com.zentv.webos.service');
  const activeSubscriptions = new Map();

  // Keep proxy service alive across playback sessions (prevent webos-service 5s idle exit)
  try {
    if (service.activityManager) {
      service.activityManager.idleTimeout = 86400;
      if (typeof service.activityManager.create === 'function') {
        service.activityManager.create(
          {
            name: 'com.zentv.webos.service.keepAlive',
            persist: true,
            explicit: true,
            iconic: false,
          },
          function () {}
        );
      }
    }
  } catch (_actErr) {
    // Safe fallback: active subscription on 'start' also keeps service alive
  }

  service.register('start', function (message) {
    if (message.isSubscription) {
      const subId = crypto.randomBytes(8).toString('hex');
      activeSubscriptions.set(subId, message);
      if (typeof message.on === 'function') {
        message.on('cancel', function () {
          activeSubscriptions.delete(subId);
        });
      }
      if (typeof message.cancel === 'function') {
        message.cancel(function () {
          activeSubscriptions.delete(subId);
        });
      }
    }

    startProxyServer(function () {
      message.respond({ returnValue: true, ok: true, port: PROXY_PORT });
    });
  });

  service.register('health', function (message) {
    startProxyServer(function () {
      message.respond({
        returnValue: true,
        ok: true,
        port: PROXY_PORT,
        activeSessions: sessions.size + matchSessions.size,
      });
    });
  });
} catch (_err) {
  // Standalone Node execution fallback (for local testing)
  startProxyServer();
}
