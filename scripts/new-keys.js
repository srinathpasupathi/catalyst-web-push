'use strict';
// npm run keys
// Makes a VAPID key pair and an admin key on this computer and writes them into the two config files.
// The private key is not printed. Nothing is sent anywhere. Existing files are left alone, because a new
// VAPID key makes all existing subscriptions useless.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function newKeys() {
  const pair = crypto.createECDH('prime256v1');
  pair.generateKeys();
  // The private key can be shorter than 32 bytes, so fill it up at the front.
  const privateKey = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32).toString('base64url');
  const adminKey = crypto.randomBytes(32).toString('hex');
  return {
    adminKey,
    env: {
      VAPID_PUBLIC_KEY: pair.getPublicKey('base64url'),
      VAPID_PRIVATE_KEY: privateKey,
      ADMIN_KEY_HASH: crypto.createHash('sha256').update(adminKey).digest('hex'),
    },
  };
}

function writeConfigs(root, subject) {
  if (!/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s/]+\.[^\s/]+.*)$/.test(subject || '')) {
    throw new Error('Usage: npm run keys -- mailto:you@example.com\nPush services use this address to reach you if your messages cause trouble.');
  }
  const files = ['push_api', 'push_sender'].map((name) => path.join(root, 'functions', name, 'catalyst-config.json'));
  const existing = files.filter((file) => fs.existsSync(file));
  if (existing.length) throw new Error(`Already there, nothing changed:\n${existing.join('\n')}`);
  const { adminKey, env } = newKeys();
  for (const file of files) {
    const config = JSON.parse(fs.readFileSync(file.replace('.json', '.example.json'), 'utf8'));
    const values = { ...env, VAPID_SUBJECT: subject };
    for (const name of Object.keys(config.deployment.env_variables)) {
      if (values[name]) config.deployment.env_variables[name] = values[name];
    }
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  }
  return { files, adminKey };
}

if (require.main === module) {
  try {
    const { files, adminKey } = writeConfigs(path.join(__dirname, '..'), process.argv[2]);
    console.log(`Written:\n${files.join('\n')}\n\nAdmin key for sending messages. Keep it somewhere safe, it is not stored:\n${adminKey}`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

module.exports = { newKeys, writeConfigs };
