'use strict';
const dns = require('node:dns').promises;
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 3;
const VIDEO_EXTENSIONS = new Set(['.3gp', '.avi', '.m4v', '.mkv', '.mov', '.mp4', '.ogv', '.webm']);
const MIME_EXTENSIONS = new Map([
  ['video/3gpp', '.3gp'],
  ['video/mp4', '.mp4'],
  ['video/ogg', '.ogv'],
  ['video/quicktime', '.mov'],
  ['video/webm', '.webm'],
  ['video/x-matroska', '.mkv'],
  ['video/x-msvideo', '.avi']
]);

const blockedAddresses = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) blockedAddresses.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
]) blockedAddresses.addSubnet(address, prefix, 'ipv6');

function parseVideoUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    throw new Error('الرابط غير صالح. أرسل رابط فيديو مباشر يبدأ بـ https://.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      (url.port && url.port !== '443') || net.isIP(hostname)) {
    throw new Error('يُسمح فقط بروابط HTTPS عامة، دون بيانات دخول أو عناوين IP مباشرة.');
  }
  url.hash = '';
  return url;
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (!family) return false;
  if (family === 4) return !blockedAddresses.check(address, 'ipv4');
  if (/^::ffff:/i.test(address)) {
    const mapped = address.slice(address.lastIndexOf(':') + 1);
    if (net.isIP(mapped) === 4) return isPublicAddress(mapped);
    return false;
  }
  return !blockedAddresses.check(address, 'ipv6');
}

async function lookupPublicAddresses(hostname) {
  const addresses = await dns.lookup(hostname, { all: true, verbatim: false });
  if (!addresses.length || addresses.some(entry => !isPublicAddress(entry.address))) {
    throw new Error('عنوان الرابط غير عام أو لا يمكن الوصول إليه بأمان.');
  }
  return addresses;
}

function requestVideo(url, addresses, filePath) {
  return new Promise((resolve, reject) => {
    const request = https.get({
      hostname: url.hostname,
      port: 443,
      path: `${url.pathname}${url.search}`,
      timeout: REQUEST_TIMEOUT_MS,
      headers: { accept: 'video/*, application/octet-stream;q=0.9, */*;q=0.1' },
      lookup(_hostname, options, callback) {
        const matches = options?.family ? addresses.filter(entry => entry.family === options.family) : addresses;
        const selected = matches[0];
        if (!selected) return callback(new Error('No public address available for this host.'));
        if (options?.all) return callback(null, matches);
        return callback(null, selected.address, selected.family);
      }
    }, response => {
      const status = response.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.resume();
        return resolve({ redirect: response.headers.location });
      }
      if (status !== 200) {
        response.resume();
        return reject(new Error(`رابط الفيديو أعاد HTTP ${status}.`));
      }

      const contentType = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const urlExtension = path.extname(url.pathname).toLowerCase();
      const extension = VIDEO_EXTENSIONS.has(urlExtension) ? urlExtension : MIME_EXTENSIONS.get(contentType);
      if ((!contentType.startsWith('video/') && !(contentType === 'application/octet-stream' && extension)) || !extension) {
        response.resume();
        return reject(new Error('الرابط لا يشير إلى ملف فيديو مباشر مدعوم.'));
      }

      const contentLength = Number(response.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > MAX_VIDEO_BYTES) {
        response.resume();
        return reject(new Error('حجم الفيديو يتجاوز الحد المسموح (20 MB).'));
      }

      let downloaded = 0;
      const limiter = new Transform({
        transform(chunk, _encoding, callback) {
          downloaded += chunk.length;
          if (downloaded > MAX_VIDEO_BYTES) return callback(new Error('حجم الفيديو يتجاوز الحد المسموح (20 MB).'));
          callback(null, chunk);
        }
      });
      pipeline(response, limiter, fs.createWriteStream(filePath))
        .then(() => resolve({ extension, contentType, size: downloaded, redirect: null }))
        .catch(reject);
    });
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error('انتهت مهلة الاتصال برابط الفيديو.')));
    request.on('error', reject);
  });
}

async function downloadVideo(value) {
  let url = parseVideoUrl(value);
  const filePath = path.join(os.tmpdir(), `tagall-video-${randomUUID()}`);
  try {
    let result;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const addresses = await lookupPublicAddresses(url.hostname);
      result = await requestVideo(url, addresses, filePath);
      if (!result.redirect) break;
      if (redirects === MAX_REDIRECTS) throw new Error('الرابط يحتوي على تحويلات كثيرة.');
      url = parseVideoUrl(new URL(result.redirect, url).href);
    }

    return {
      filePath,
      fileName: `video${result.extension}`,
      contentType: result.contentType,
      size: result.size,
      async cleanup() {
        await fs.promises.unlink(filePath).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
    };
  } catch (error) {
    await fs.promises.unlink(filePath).catch(unlinkError => {
      if (unlinkError.code !== 'ENOENT') throw unlinkError;
    });
    throw error;
  }
}

module.exports = { downloadVideo, isPublicAddress, parseVideoUrl };
