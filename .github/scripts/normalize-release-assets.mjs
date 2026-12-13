import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function normalizeRevisionAssets(directory, tag) {
  const match = /^v(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(tag);
  if (!match) throw new Error('Invalid release tag');
  const tagVer = tag.slice(1);
  const baseVer = match[1];
  const files = await readdir(directory, { withFileTypes: true });
  const installers = files.filter(file => file.isFile() && /^easytier-gui_.+_x64-setup\.exe$/.test(file.name));
  if (installers.length !== 1) throw new Error(`Expected one NSIS installer, found ${installers.length}`);

  const found = installers[0].name;
  const expected = `easytier-gui_${tagVer}_x64-setup.exe`;
  if (found === expected) return;
  if (tagVer === baseVer || found !== `easytier-gui_${baseVer}_x64-setup.exe`) {
    throw new Error(`Mismatched NSIS installer version for ${tag}: ${found}`);
  }
  await rename(join(directory, found), join(directory, expected));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await normalizeRevisionAssets(...process.argv.slice(2));
}
