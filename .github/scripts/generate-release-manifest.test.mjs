import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateManifest } from './generate-release-manifest.mjs';
import { normalizeRevisionAssets } from './normalize-release-assets.mjs';

const commit = 'a'.repeat(40);
const builtAt = '2026-10-02T00:00:00.000Z';
const assets = [
  ['app-arm64-release.apk', 'android-arm64-apk', 'android', 'arm64-v8a', 'apk', true],
  ['easytier-gui_2.7.1_x64-setup.exe', 'windows-x64-gui', 'windows', 'x86_64', 'gui', true],
  ['easytier-linux-x86_64-v2.7.1.zip', 'linux-x64-cli', 'linux', 'x86_64', 'cli', true],
  ['easytier-windows-x86_64-v2.7.1.zip', 'windows-x64-cli', 'windows', 'x86_64', 'cli', false],
];

async function fixture(t, filenames = assets.map(([name]) => name)) {
  const directory = await mkdtemp(join(tmpdir(), 'release-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const name of filenames.toReversed()) await writeFile(join(directory, name), `包:${name}`);
  return directory;
}

test('release metadata has the exact download contract, byte sizes and sorted checksums across reruns', async t => {
  const dir = await fixture(t);
  const artifacts = assets.map(([filename, id, platform, arch, kind, recommended]) => ({
    id, platform, arch, kind, recommended, filename, path: `v2.7.1/${filename}`,
    size: Buffer.byteLength(`包:${filename}`),
    sha256: createHash('sha256').update(`包:${filename}`).digest('hex'),
  }));
  const read = async () => Promise.all(['manifest.json', 'SHA256SUMS'].map(name => readFile(join(dir, name), 'utf8')));
  await normalizeRevisionAssets(dir, 'v2.7.1');
  await generateManifest(dir, 'v2.7.1', commit, builtAt);
  const [json, sums] = await read();
  assert.deepEqual(JSON.parse(json), {
    schema_version: 1, version: 'v2.7.1', tag: 'v2.7.1', built_at: builtAt, commit,
    install_script: { linux: '/releases/scripts/install-linux.sh' }, artifacts,
  });
  assert.equal(sums, artifacts.map(a => `${a.sha256}  ${a.filename}\n`).join(''));
  await generateManifest(dir, 'v2.7.1', commit, builtAt);
  assert.deepEqual(await read(), [json, sums]);
});

const baseInstaller = 'easytier-gui_2.7.1_x64-setup.exe';
const revisionInstaller = 'easytier-gui_2.7.1-r2_x64-setup.exe';

test('normalization renames only the base installer before generating revision metadata', async t => {
  const filenames = [
    'app-arm64-release.apk',
    baseInstaller,
    'easytier-linux-x86_64-v2.7.1-r2.zip',
    'easytier-windows-x86_64-v2.7.1-r2.zip',
  ];
  const dir = await fixture(t, filenames);
  await normalizeRevisionAssets(dir, 'v2.7.1-r2');
  assert.equal(await readFile(join(dir, revisionInstaller), 'utf8'), `包:${baseInstaller}`);
  await normalizeRevisionAssets(dir, 'v2.7.1-r2'); // Already normalized.
  await generateManifest(dir, 'v2.7.1-r2', commit, builtAt);
  filenames[1] = revisionInstaller;
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.tag, 'v2.7.1-r2');
  assert.equal(manifest.version, 'v2.7.1-r2');
  assert.deepEqual(manifest.artifacts.map(a => a.filename), filenames);
  assert.deepEqual(manifest.artifacts.map(a => a.path), filenames.map(name => `v2.7.1-r2/${name}`));
});

for (const [reason, files, error] of [
  ['mismatched', ['easytier-gui_2.7.0_x64-setup.exe'], /Mismatched NSIS installer/],
  ['missing', [], /found 0/],
  ['ambiguous', [baseInstaller, revisionInstaller], /found 2/],
]) {
  test(`rejects ${reason} NSIS installer before generating a manifest`, async t => {
    const dir = await fixture(t, files);
    await assert.rejects(normalizeRevisionAssets(dir, 'v2.7.1-r2'), error);
  });
}

test('rejects invalid release tags before renaming', async t => {
  const dir = await fixture(t);
  await assert.rejects(normalizeRevisionAssets(dir, 'v2.7.1-r/2'), /Invalid release tag/);
});

test('incomplete, empty and mismatched release sets cannot produce a manifest', async t => {
  const dir = await fixture(t);
  const run = () => generateManifest(dir, 'v2.7.1', commit, builtAt);
  await assert.rejects(generateManifest(dir, 'v2.7.2', commit, builtAt), /Unexpected release asset/);
  const apk = join(dir, 'app-arm64-release.apk');
  await writeFile(apk, '');
  await assert.rejects(run(), /Empty release asset/);
  await rm(apk);
  await assert.rejects(run(), /Missing release asset/);
  await assert.rejects(readFile(join(dir, 'manifest.json')), { code: 'ENOENT' });
});
