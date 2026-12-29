import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withSettings, US_SWITCHES } from './setup-us-verification.mjs';

test('adds missing US switches with comments and keeps other settings', () => {
  const out = withSettings('PORT=4000\n', US_SWITCHES);
  assert.match(out, /^PORT=4000$/m);
  for (const key of Object.keys(US_SWITCHES)) assert.match(out, new RegExp('^' + key + '=enabled$', 'm'));
  assert.equal(withSettings(out, US_SWITCHES), out);
});

test('replaces an old value instead of adding a second line', () => {
  const out = withSettings('ONBOARDING_OCR_CONFIG_FILE=C:\\someone-else\\config.json\nX=1\n', { ONBOARDING_OCR_CONFIG_FILE: ['OCR', 'C:\\me\\config.json'] });
  assert.equal(out, 'ONBOARDING_OCR_CONFIG_FILE=C:\\me\\config.json\nX=1\n');
});

test('leaves commented examples alone', () => {
  const out = withSettings('# ONBOARDING_ADDRESS_CHECK=enabled\n', { ONBOARDING_ADDRESS_CHECK: ['Address', 'enabled'] });
  assert.match(out, /^# ONBOARDING_ADDRESS_CHECK=enabled$/m);
  assert.match(out, /^ONBOARDING_ADDRESS_CHECK=enabled$/m);
});

test('works on an empty file', () => {
  assert.equal(withSettings('', { A: ['Comment', '1'] }), '# Comment\nA=1\n');
});
