'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { readVapid } = require('../functions/push_sender/push');

const ROOT = path.join(__dirname, '..');

test('npm run keys writes working keys, prints only the admin key, and never overwrites', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-push-keys-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const file of ['scripts/new-keys.js', 'functions/push_api/catalyst-config.example.json', 'functions/push_sender/catalyst-config.example.json']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  const script = path.join(dir, 'scripts/new-keys.js');
  assert.equal(spawnSync(process.execPath, [script]).status, 1, 'needs a contact address');
  const out = execFileSync(process.execPath, [script, 'mailto:owner@example.com'], { encoding: 'utf8' });
  const env = (name) => JSON.parse(fs.readFileSync(path.join(dir, 'functions', name, 'catalyst-config.json'), 'utf8')).deployment.env_variables;
  const sender = env('push_sender');
  assert.equal(readVapid(sender).subject, 'mailto:owner@example.com');
  assert.equal(out.includes(sender.VAPID_PRIVATE_KEY), false);
  assert.equal(env('push_api').VAPID_PUBLIC_KEY, sender.VAPID_PUBLIC_KEY);
  assert.equal('VAPID_PRIVATE_KEY' in env('push_api'), false, 'the public function does not get the private key');
  assert.equal(crypto.createHash('sha256').update(out.trim().split('\n').at(-1)).digest('hex'), env('push_api').ADMIN_KEY_HASH);

  assert.equal(spawnSync(process.execPath, [script, 'mailto:owner@example.com']).status, 1);
  assert.deepEqual(env('push_sender'), sender);
});

test('git ignores the files with the keys', () => {
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^functions\/\*\/catalyst-config\.json$/m);
});
