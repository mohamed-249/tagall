'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isPublicAddress, parseVideoUrl } = require('./video-downloader');

test('only accepts direct HTTPS URLs without credentials or IP literals', () => {
  assert.equal(parseVideoUrl('https://cdn.example/video.mp4?token=abc').pathname, '/video.mp4');
  for (const url of [
    'http://cdn.example/video.mp4',
    'https://127.0.0.1/video.mp4',
    'https://[::1]/video.mp4',
    'https://user:pass@cdn.example/video.mp4'
  ]) {
    assert.throws(() => parseVideoUrl(url));
  }
});

test('rejects private and reserved destinations while allowing public addresses', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', 'fc00::1', 'fe80::1']) {
    assert.equal(isPublicAddress(address), false, `${address} must be blocked`);
  }
  assert.equal(isPublicAddress('1.1.1.1'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
});
