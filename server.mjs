import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { detectPlatform, platforms, extractPlatform } from './platforms.mjs';
import watermarkReviews from './watermark-reviews.json' with { type: 'json' };

const port = Number(process.env.PORT || 3081);
const host = process.env.HOST || (process.env.CODESPACES === 'true' ? '0.0.0.0' : '127.0.0.1');
const forwardedOrigin = process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  ? `https://${process.env.CODESPACE_NAME}-${port}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`
  : undefined;
const publicOrigin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : forwardedOrigin;
const root = new URL('./public/', import.meta.url);
const pages = new Map([['/', 'index.html'], ['/style.css', 'style.css'], ['/app.js', 'app.js']]);
const types = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' };
const rates = new Map();
const mediaTickets = new Map();
const mobileAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const desktopAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

function reply(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function allowedOrigin(req) {
  if (!req.headers.origin) return true;
  if (publicOrigin) return req.headers.origin === publicOrigin;
  return req.headers.origin === `http://${req.headers.host}` || req.headers.origin === `https://${req.headers.host}`;
}

function allowedPage(url) {
  return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
    Boolean(detectPlatform(url.href));
}

async function fetchPage(input) {
  let url = new URL(input);
  const platform = detectPlatform(input);
  for (let step = 0; step < 6; step++) {
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (!allowedPage(url) || detectPlatform(url.href) !== platform) throw new Error('仅支持抖音、快手、B站和小红书的公开分享链接。');
    const addresses = await lookup(url.hostname, { all: true });
    if (!addresses.length || addresses.some(({ address }) => net.isIP(address) !== 4 || /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|224|255)\./.test(address))) {
      throw new Error('链接的网络地址不可访问。');
    }
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12000), headers: { 'User-Agent': platform === 'bilibili' ? desktopAgent : mobileAgent, Accept: platform === 'kuaishou' ? '*/*' : 'text/html' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const target = response.headers.get('location');
      await response.body?.cancel();
      if (!target) throw new Error('分享链接跳转失败。');
      url = new URL(target, url);
      continue;
    }
    if (!response.ok) throw new Error(`平台暂时无法访问（${response.status}），请稍后重试。`);
    if (!response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      throw new Error('链接未返回视频分享页面。');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) throw new Error('分享页面过大，暂时无法处理。');
      chunks.push(chunk);
    }
    return { html: Buffer.concat(chunks).toString('utf8'), source: url.href };
  }
  throw new Error('分享链接跳转次数过多。');
}

function decode(value) {
  return value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('\\u002F', '/').replaceAll('\\/', '/');
}

function metadata(html, key) {
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = Object.fromEntries([...tag[0].matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)].map(m => [m[1].toLowerCase(), m[2]]));
    if (attributes.property === key || attributes.name === key) return decode(attributes.content || '');
  }
  return '';
}

function safeMedia(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
      ['douyin.com', 'douyinvod.com', 'bytecdn.cn', 'byteimg.com', 'ibytedtos.com', 'snssdk.com', 'kwimgs.com', 'kwai.net', 'kwaicdn.com', 'ksapisrv.com', 'bilivideo.com', 'bilivideo.cn', 'bilivideo.net', 'acgvideo.com', 'xhscdn.com'].some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ? url.href : '';
  } catch { return ''; }
}

async function cleanPlayback(input) {
  const url = new URL(input);
  if (!url.hostname.endsWith('.snssdk.com') || url.pathname !== '/aweme/v1/playwm/') {
    throw new Error('这条作品暂未找到可验证的无水印播放源，请尝试其他公开作品。');
  }
  url.pathname = '/aweme/v1/play/';
  url.searchParams.delete('logo_name');
  // Keep the resource identifier supplied by the public share page.
  return verifyMedia([url.href], 'https://www.douyin.com/');
}

async function mediaResponse(input, referer, range, signal = AbortSignal.timeout(20000)) {
  let target = new URL(input);
  for (let step = 0; step < 6; step++) {
    if (!safeMedia(target.href)) throw new Error('视频资源跳转到暂不支持的地址。');
    const response = await fetch(target, {
      redirect: 'manual', signal,
      headers: { 'User-Agent': desktopAgent, Referer: referer, ...(range ? { Range: range } : {}) }
    });
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel();
      target = new URL(location, target);
      continue;
    }
    return { response, url: target.href };
  }
  throw new Error('视频资源跳转次数过多。');
}

async function verifyMedia(candidates, referer) {
  for (const candidate of candidates.slice(0, 4)) {
    const url = safeMedia(candidate);
    if (!url) continue;
    try {
      const { response, url: resolved } = await mediaResponse(url, referer, 'bytes=0-1023');
      const type = (response.headers.get('content-type') || '').toLowerCase();
      const reader = type.startsWith('application/octet-stream') ? response.body.getReader() : null;
      const firstChunk = reader ? await reader.read() : null;
      const isMp4 = firstChunk?.value && Buffer.from(firstChunk.value).subarray(4, 8).toString() === 'ftyp';
      const valid = [200, 206].includes(response.status) && (type.startsWith('video/') || isMp4);
      if (reader) await reader.cancel();
      else await response.body?.cancel();
      if (valid) return resolved;
    } catch { /* Try the backup addresses supplied by the platform. */ }
  }
  throw new Error('原始播放源暂不可用，请稍后重新提取。');
}

function mediaResourcePath(path) {
  const start = path.indexOf('/video/tos/');
  return start < 0 ? path : path.slice(start);
}

function resultWithTicket(result) {
  const mediaPath = new URL(result.video).pathname;
  const review = watermarkReviews.find(item => item.platform === result.platform && mediaResourcePath(item.mediaPath) === mediaResourcePath(mediaPath));
  const now = Date.now();
  for (const [key, ticket] of mediaTickets) if (ticket.expires < now) mediaTickets.delete(key);
  if (mediaTickets.size >= 200) mediaTickets.delete(mediaTickets.keys().next().value);
  const id = randomUUID();
  mediaTickets.set(id, { url: result.video, referer: result.referer, expires: now + 30 * 60000 });
  const preview = `/api/media/${id}`;
  const { referer, ...publicResult } = result;
  let watermark = result.watermark;
  if (review?.status === 'clear') watermark = '已抽查画面，未见水印';
  if (review?.status === 'embedded') watermark = '已获取原始播放源，原视频内嵌的作者署名或投稿标记仍会保留';
  return { ...publicResult, watermark, preview, download: `${preview}?download=1`, parserVersion: 3, createdAt: new Date().toISOString() };
}

function sharedVideo(html) {
  // Read JSON page data without executing the page's scripts.
  const raw = html.match(/_ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/)?.[1];
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    const page = Object.values(data.loaderData || {}).find(value => value?.videoInfoRes);
    const item = page?.videoInfoRes?.item_list?.[0];
    const video = item?.video?.play_addr?.url_list?.map(safeMedia).find(Boolean);
    if (!video) return null;
    return { title: item.desc || '抖音视频', video, watermark: new URL(video).pathname.includes('/playwm/') ? '平台提供带水印版本' : '未验证' };
  } catch { return null; }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const requestUrl = new URL(req.url, 'http://localhost');
    const path = requestUrl.pathname;
    if (req.method === 'GET' && path === '/api/health') return reply(res, 200, { ok: true, version: '0.1.0' });
    if (req.method === 'GET' && path.startsWith('/api/media/')) {
      const ticket = mediaTickets.get(path.slice('/api/media/'.length));
      if (!ticket || ticket.expires < Date.now()) return reply(res, 410, { error: '视频地址已过期，请重新提取。' });
      const range = req.headers.range;
      if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return reply(res, 416, { error: '视频读取范围无效。' });
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60000)]);
      const { response } = await mediaResponse(ticket.url, ticket.referer, range, signal);
      if (response.status === 416) {
        await response.body?.cancel();
        res.writeHead(416, { 'Content-Range': response.headers.get('content-range') || 'bytes */0' });
        return res.end();
      }
      const upstreamType = response.headers.get('content-type') || '';
      if (![200, 206].includes(response.status) || !(upstreamType.startsWith('video/') || upstreamType.startsWith('application/octet-stream'))) {
        await response.body?.cancel();
        return reply(res, 502, { error: '视频读取失败，请重新提取。' });
      }
      const headers = { 'Content-Type': upstreamType.startsWith('video/') ? upstreamType : 'video/mp4', 'Cache-Control': 'no-store' };
      for (const name of ['content-length', 'content-range', 'accept-ranges']) {
        if (response.headers.has(name)) headers[name] = response.headers.get(name);
      }
      if (requestUrl.searchParams.get('download') === '1') headers['Content-Disposition'] = 'attachment; filename="video.mp4"';
      res.writeHead(response.status, headers);
      await pipeline(Readable.fromWeb(response.body), res);
      return;
    }
    if (req.method === 'POST' && path === '/api/parse') {
      if (!allowedOrigin(req)) return reply(res, 403, { error: '请求来源无效。' });
      const address = req.socket.remoteAddress;
      const now = Date.now();
      for (const [key, value] of rates) if (now - value.start > 60000) rates.delete(key);
      const rate = rates.get(address) || { start: now, count: 0 };
      rates.set(address, rate);
      if (++rate.count > 10) return reply(res, 429, { error: '操作较频繁，请一分钟后重试。' });
      const chunks = [];
      let bodySize = 0;
      for await (const chunk of req) {
        bodySize += chunk.length;
        if (bodySize > 8192) return reply(res, 413, { error: '分享内容过长。' });
        chunks.push(chunk);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(res, 400, { error: '请求格式错误。' }); }
      const text = typeof data.text === 'string' ? data.text.replace(/\\([:./?&=~])/g, '$1') : '';
      const link = text.match(/https?:\/\/[^\s<>"\u3400-\u9fff，。！）)]+/i)?.[0]?.replace(/[.,!;\]}]+$/, '');
      if (!link) return reply(res, 400, { error: '请粘贴包含链接的视频分享内容。' });
      const platform = detectPlatform(link);
      if (!platform) return reply(res, 400, { error: '目前支持抖音、快手、B站和小红书链接。' });
      let { html, source } = await fetchPage(link);
      if (platform !== 'douyin') {
        const result = await extractPlatform(platform, html, source);
        const video = await verifyMedia(result.candidates, result.referer);
        const { candidates, ...details } = result;
        return reply(res, 200, resultWithTicket({ ...details, video, source, platform, platformName: platforms[platform].name }));
      }
      const videoId = new URL(source).pathname.match(/\/(?:share\/)?video\/(\d+)/)?.[1];
      if (videoId && new URL(source).hostname !== 'www.iesdouyin.com') {
        ({ html, source } = await fetchPage(`https://www.iesdouyin.com/share/video/${videoId}/`));
      }
      const shared = sharedVideo(html);
      const video = shared?.video || safeMedia(metadata(html, 'og:video:secure_url') || metadata(html, 'og:video:url') || metadata(html, 'og:video'));
      if (!video) return reply(res, 422, { error: '平台返回的页面未提供视频地址，可能是访问校验页。当前公开页面解析方式无法提取这条作品。你可以打开原链接查看，或尝试其他公开作品。', source });
      const cleanVideo = await cleanPlayback(video);
      return reply(res, 200, resultWithTicket({ title: shared?.title || metadata(html, 'og:title') || '抖音视频', video: cleanVideo, source, platform, platformName: '抖音', watermark: '无水印播放源', referer: 'https://www.douyin.com/' }));
    }
    if (req.method === 'GET' && pages.has(path)) {
      const file = pages.get(path);
      res.writeHead(200, { 'Content-Type': types[file.split('.').pop()], 'Cache-Control': 'no-cache' });
      if (file === 'index.html') {
        const [html, css] = await Promise.all([readFile(new URL(file, root), 'utf8'), readFile(new URL('style.css', root), 'utf8')]);
        return res.end(html.replace('<link rel="stylesheet" href="./style.css">', `<style>${css}</style>`));
      }
      return res.end(await readFile(fileURLToPath(new URL(file, root))));
    }
    reply(res, 404, { error: '页面不存在。' });
  } catch (error) {
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    const networkDenied = ['EACCES', 'EPERM'].includes(error.cause?.code);
    reply(res, 400, { error: networkDenied ? '服务端的联网权限被运行环境限制，请在允许联网的环境中启动服务。' : error.name === 'TimeoutError' ? '平台响应超时，请稍后重试。' : error.message === 'fetch failed' ? '服务端无法连接平台，请检查服务器网络后重试。' : error.message });
  }
});
server.listen(port, host, () => {
  console.log(`轻取视频已启动 http://localhost:${port}`);
  if (publicOrigin) console.log(`访问地址 ${publicOrigin}`);
});

if (port === 3081 && host === '127.0.0.1') {
  const previousEntry = http.createServer((req, res) => {
    res.writeHead(302, { Location: 'http://localhost:3081/', 'Cache-Control': 'no-store' });
    res.end();
  });
  previousEntry.on('error', error => console.warn(`旧入口跳转未启动（${error.code}），请打开 http://localhost:3081/`));
  previousEntry.listen(3080, '127.0.0.1', () => console.log('旧入口 http://localhost:3080 已跳转到修复版'));
}
