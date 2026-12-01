#!/usr/bin/env node
// Explicit, cross-platform store build; normal build:chrome remains available for local OAuth.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--pack')) {
  console.error('Usage: node scripts/build-chrome-store.cjs [--pack]');
  process.exit(1);
}
const env = { ...process.env, GPT_VOYAGER_STORE_BUILD: 'true', __DEV__: 'false' };
delete env.GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID;
delete env.VITE_GOOGLE_OAUTH_CLIENT_ID;

function run(argv) {
  const result = spawnSync(process.execPath, argv, { cwd: repoRoot, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Chrome store build stopped (${result.signal || result.status || 'unknown exit'}).`);
  }
}

try {
  const vite = path.join(path.dirname(require.resolve('vite/package.json', { paths: [repoRoot] })), 'bin', 'vite.js');
  if (!fs.existsSync(vite)) throw new Error('Vite is not installed; install project dependencies first.');
  run([vite, 'build', '--config', 'vite.config.chrome.ts', '--mode', 'production']);
  if (args[0] === '--pack') run([path.join(repoRoot, 'scripts/pack-chrome.cjs')]);
} catch (error) {
  console.error(`[build:chrome:store] ${error.message}`);
  process.exitCode = 1;
}
