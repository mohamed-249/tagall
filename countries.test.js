'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { COUNTRIES, COUNTRY_CODES, makeInternationalNumber } = require('./countries');

test('country selector includes all supported calling-code regions', () => {
  assert.equal(COUNTRIES.size, 245);
  assert.equal(COUNTRY_CODES[0], 'SD');
  assert.equal(COUNTRIES.get('SD').callingCode, '249');
});

test('local Sudanese numbers are converted to international format', () => {
  assert.equal(makeInternationalNumber('SD', '0912345678'), '249912345678');
});

test('national zero is preserved for Italy and invalid numbers are rejected', () => {
  assert.equal(makeInternationalNumber('IT', '0212345678'), '390212345678');
  assert.equal(makeInternationalNumber('ZZ', '12345678'), null);
  assert.equal(makeInternationalNumber('SD', '123'), null);
});
