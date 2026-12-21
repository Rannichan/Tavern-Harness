import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GITHUB_OAUTH_CLIENT_ID,
  deviceCodeForm,
  deviceTokenForm,
  normalizeDeviceCodeGrant,
  normalizeDeviceTokenResult,
  parseDeviceCodePayload,
} from '../server/local-service/github-device-flow.mjs';

const DEVICE_CODE = '2f4fb50a64420e10b84ccc4b70938031d08b15fc';

test('device code payload accepts only a sane device_code', () => {
  assert.equal(parseDeviceCodePayload({ device_code: DEVICE_CODE }), DEVICE_CODE);
  assert.equal(parseDeviceCodePayload({ device_code: 'short' }), null);
  assert.equal(parseDeviceCodePayload({ device_code: `${DEVICE_CODE} extra` }), null);
  assert.equal(parseDeviceCodePayload({ device_code: 42 }), null);
  assert.equal(parseDeviceCodePayload(null), null);
  assert.equal(parseDeviceCodePayload('not-an-object'), null);
});

test('upstream forms always pin the client id and grant type', () => {
  const codeForm = new URLSearchParams(deviceCodeForm());
  assert.equal(codeForm.get('client_id'), GITHUB_OAUTH_CLIENT_ID);

  const tokenForm = new URLSearchParams(deviceTokenForm(DEVICE_CODE));
  assert.equal(tokenForm.get('client_id'), GITHUB_OAUTH_CLIENT_ID);
  assert.equal(tokenForm.get('device_code'), DEVICE_CODE);
  assert.equal(tokenForm.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
});

test('device code grant response is normalized and validated', () => {
  const payload = {
    device_code: DEVICE_CODE,
    user_code: 'F2FD-566F',
    verification_uri: 'https://github.com/login/device',
    expires_in: 899,
    interval: 5,
  };
  assert.deepEqual(normalizeDeviceCodeGrant(payload), {
    deviceCode: DEVICE_CODE,
    userCode: 'F2FD-566F',
    verificationUri: 'https://github.com/login/device',
    expiresIn: 899,
    interval: 5,
  });

  assert.equal(normalizeDeviceCodeGrant({ ...payload, verification_uri: 'http://insecure.example' }), null);
  assert.equal(normalizeDeviceCodeGrant({ ...payload, user_code: '' }), null);
  assert.equal(normalizeDeviceCodeGrant({ device_code: DEVICE_CODE }), null);
});

test('device code grant falls back to safe defaults for missing limits', () => {
  const grant = normalizeDeviceCodeGrant({
    device_code: DEVICE_CODE,
    user_code: 'F2FD-566F',
    verification_uri: 'https://github.com/login/device',
  });
  assert.equal(grant?.expiresIn, 900);
  assert.equal(grant?.interval, 5);
});

test('token polling responses map to explicit statuses', () => {
  assert.deepEqual(normalizeDeviceTokenResult({ access_token: 'gho_x' }), { status: 'authorized', token: 'gho_x' });
  assert.deepEqual(normalizeDeviceTokenResult({ error: 'authorization_pending' }), { status: 'pending' });
  assert.deepEqual(normalizeDeviceTokenResult({ error: 'slow_down', interval: 10 }), { status: 'slow_down', interval: 10 });
  assert.deepEqual(normalizeDeviceTokenResult({ error: 'access_denied' }), { status: 'denied' });
  assert.deepEqual(normalizeDeviceTokenResult({ error: 'expired_token' }), { status: 'expired' });

  const error = normalizeDeviceTokenResult({ error: 'incorrect_client_credentials', error_description: 'Bad client id' });
  assert.deepEqual(error, { status: 'error', message: 'Bad client id' });
  assert.deepEqual(normalizeDeviceTokenResult(null), { status: 'error', message: 'invalid_response' });
});
