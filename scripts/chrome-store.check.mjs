import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadConfigFromFile } from 'vite';
import JSZip from 'jszip';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modules = path.dirname(path.dirname(require.resolve('vite/package.json')));
const sourceManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const sourcePackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function makeFixture(t, linkModules = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gptv chrome store '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(sourcePackage));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(sourceManifest));
  if (linkModules) fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'junction');
  return dir;
}

function setEnv(t, values) {
  const before = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
}

async function manifestFromRealBase(t, store) {
  const dir = makeFixture(t);
  fs.copyFileSync(path.join(root, 'vite.config.base.ts'), path.join(dir, 'vite.config.base.ts'));
  fs.writeFileSync(path.join(dir, 'manifest.dev.json'), JSON.stringify({ key: 'development-only-key' }));
  fs.writeFileSync(path.join(dir, '.env.local'), 'GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID=123456-local-test.apps.googleusercontent.com\n');
  // These unrelated plugins are stubbed only because the audit source ZIP omits their source.
  // The actual Vite loader, actual base config and all OAuth selection code run unchanged.
  fs.writeFileSync(path.join(dir, 'custom-vite-plugins.ts'), `
    export const crxI18n = () => ({ name: 'fixture-i18n' });
    export const stripDevIcons = () => ({ name: 'fixture-icons' });
    export const stripI18nDescriptions = () => ({ name: 'fixture-descriptions' });
  `);
  fs.writeFileSync(path.join(dir, 'audit.config.ts'), `
    import base, { baseManifest } from './vite.config.base';
    export default { ...base, define: { AUDIT_MANIFEST: JSON.stringify(baseManifest) } };
  `);
  setEnv(t, {
    GPT_VOYAGER_STORE_BUILD: store ? 'true' : undefined,
    __DEV__: store ? 'true' : 'false',
    GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID: store ? '654321-shell-test.apps.googleusercontent.com' : undefined,
    VITE_GOOGLE_OAUTH_CLIENT_ID: store ? '987654-vite-test.apps.googleusercontent.com' : undefined,
  });
  const result = await loadConfigFromFile({ command: 'build', mode: 'production' }, path.join(dir, 'audit.config.ts'));
  assert.ok(result);
  return JSON.parse(result.config.define.AUDIT_MANIFEST);
}

test('ordinary local Chrome build preserves the documented .env.local override', async t => {
  const manifest = await manifestFromRealBase(t, false);
  assert.equal(manifest.oauth2.client_id, '123456-local-test.apps.googleusercontent.com');
});

test('explicit store build ignores file, shell and dev-manifest overrides', async t => {
  const manifest = await manifestFromRealBase(t, true);
  assert.equal(manifest.oauth2.client_id, sourceManifest.oauth2.client_id);
  assert.equal(manifest.key, undefined);
  assert.deepEqual(manifest.oauth2.scopes, ['https://www.googleapis.com/auth/drive.file']);
});

function preparePack(t, mutate) {
  const dir = makeFixture(t);
  fs.copyFileSync(path.join(root, 'scripts/pack-chrome.cjs'), path.join(dir, 'scripts/pack-chrome.cjs'));
  fs.mkdirSync(path.join(dir, 'dist_chrome'), { recursive: true });
  const manifest = structuredClone(sourceManifest);
  mutate?.(manifest);
  fs.writeFileSync(path.join(dir, 'dist_chrome/manifest.json'), JSON.stringify(manifest));
  for (const locale of fs.readdirSync(path.join(root, 'src/locales'))) {
    const source = path.join(root, 'src/locales', locale, 'messages.json');
    if (!fs.existsSync(source)) continue;
    for (const rel of [`src/locales/${locale}`, `dist_chrome/_locales/${locale === 'zh' ? 'zh_CN' : locale}`]) {
      fs.mkdirSync(path.join(dir, rel), { recursive: true });
      fs.copyFileSync(source, path.join(dir, rel, 'messages.json'));
    }
  }
  return { dir, output: path.join(dir, 'store_packages', `chatgpt-voyager-${sourcePackage.version}-chrome.zip`) };
}

for (const [label, mutate] of [
  ['local OAuth ID', m => { m.oauth2.client_id = '123456-test.apps.googleusercontent.com'; }],
  ['extra OAuth scope', m => { m.oauth2.scopes.push('https://www.googleapis.com/auth/drive'); }],
  ['mandatory identity permission', m => { m.permissions.push('identity'); }],
  ['missing optional identity permission', m => { m.optional_permissions = []; }],
]) {
  test(`packer rejects ${label} without publishing a new ZIP`, t => {
    const { dir, output } = preparePack(t, mutate);
    const result = spawnSync(process.execPath, ['scripts/pack-chrome.cjs'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /Refusing store ZIP/);
    assert.equal(fs.existsSync(output), false);
  });
}

test('packer accepts official OAuth metadata and ZIP readback preserves it', async t => {
  const { dir, output } = preparePack(t);
  const result = spawnSync(process.execPath, ['scripts/pack-chrome.cjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const zip = await JSZip.loadAsync(fs.readFileSync(output));
  const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
  assert.equal(manifest.oauth2.client_id, sourceManifest.oauth2.client_id);
});

function cliFixture(t) {
  const dir = makeFixture(t, false);
  fs.copyFileSync(path.join(root, 'scripts/build-chrome-store.cjs'), path.join(dir, 'scripts/build-chrome-store.cjs'));
  fs.mkdirSync(path.join(dir, 'node_modules/vite/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/vite/package.json'), '{"name":"vite","type":"module"}');
  fs.writeFileSync(path.join(dir, 'node_modules/vite/bin/vite.js'), `
    import fs from 'node:fs';
    fs.writeFileSync('called.json', JSON.stringify({args: process.argv.slice(2), store: process.env.GPT_VOYAGER_STORE_BUILD,
      dev: process.env.__DEV__, custom: process.env.GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID,
      viteCustom: process.env.VITE_GOOGLE_OAUTH_CLIENT_ID}));
    process.exitCode = Number(process.env.GV_STORE_TEST_EXIT || 0);
  `);
  fs.writeFileSync(path.join(dir, 'scripts/pack-chrome.cjs'), "require('node:fs').writeFileSync('packed.txt', 'ok');");
  return dir;
}

test('portable release CLI sanitizes inherited env and builds before packing', t => {
  const dir = cliFixture(t);
  const result = spawnSync(process.execPath, ['scripts/build-chrome-store.cjs', '--pack'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, __DEV__: 'true', GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID: 'test', VITE_GOOGLE_OAUTH_CLIENT_ID: 'test2' },
  });
  assert.equal(result.status, 0, result.stderr);
  const called = JSON.parse(fs.readFileSync(path.join(dir, 'called.json'), 'utf8'));
  assert.deepEqual(called, { args: ['build', '--config', 'vite.config.chrome.ts', '--mode', 'production'], store: 'true', dev: 'false' });
  assert.equal(fs.readFileSync(path.join(dir, 'packed.txt'), 'utf8'), 'ok');
});

test('failed release build does not proceed to pack stale outputs', t => {
  const dir = cliFixture(t);
  const result = spawnSync(process.execPath, ['scripts/build-chrome-store.cjs', '--pack'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, GV_STORE_TEST_EXIT: '23' },
  });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(dir, 'packed.txt')), false);
});
