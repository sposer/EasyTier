import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function generateManifest(directory, tag, commit, builtAt) {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error('Invalid release tag');
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Expected the build commit SHA');
  const manifest = {
    schema_version: 1,
    version: tag,
    tag,
    built_at: new Date(builtAt).toISOString(),
    commit,
    install_script: { linux: '/releases/scripts/install-linux.sh' },
    artifacts: [],
  };
  const expected = new Map([
    [`easytier-gui_${tag.slice(1)}_x64-setup.exe`, { id: 'windows-x64-gui', platform: 'windows', arch: 'x86_64', kind: 'gui', recommended: true }],
    [`easytier-windows-x86_64-${tag}.zip`, { id: 'windows-x64-cli', platform: 'windows', arch: 'x86_64', kind: 'cli', recommended: false }],
    ['app-arm64-release.apk', { id: 'android-arm64-apk', platform: 'android', arch: 'arm64-v8a', kind: 'apk', recommended: true }],
    [`easytier-linux-x86_64-${tag}.zip`, { id: 'linux-x64-cli', platform: 'linux', arch: 'x86_64', kind: 'cli', recommended: true }],
  ]);
  const files = await readdir(directory, { withFileTypes: true });
  const names = files.filter(file => file.name !== 'manifest.json' && file.name !== 'SHA256SUMS');
  for (const file of names) {
    if (!file.isFile() || !expected.has(file.name)) throw new Error(`Unexpected release asset: ${file.name}`);
  }
  for (const filename of [...expected.keys()].sort()) {
    if (!names.some(file => file.name === filename)) throw new Error(`Missing release asset: ${filename}`);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(join(directory, filename))) {
      size += chunk.length;
      hash.update(chunk);
    }
    if (!size) throw new Error(`Empty release asset: ${filename}`);
    manifest.artifacts.push({
      ...expected.get(filename), filename, path: `${tag}/${filename}`, size, sha256: hash.digest('hex'),
    });
  }
  const sums = manifest.artifacts.map(({ sha256, filename }) => `${sha256}  ${filename}\n`).join('');
  await writeFile(join(directory, 'SHA256SUMS'), sums);
  await writeFile(join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await generateManifest(...process.argv.slice(2));
}
