#!/usr/bin/env node
import { lstat, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULE_KINDS } from '../src/contract.ts';
import { packageModule, usesModuleSdk } from './module-sdk/compiler.mjs';
import { buildReactModule } from './react.mjs';

export async function buildReactPackage(directory) {
  const root = await realpath(directory);
  const metadataPath = join(root, 'package.json');
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  if (!Array.isArray(metadata.caraer?.modules) || metadata.caraer.modules.length === 0) {
    throw new Error('The CMS package has no module inventory.');
  }
  if (typeof metadata.name !== 'string' || typeof metadata.version !== 'string' ||
      typeof metadata.exports !== 'object' || Array.isArray(metadata.exports)) {
    throw new Error('The CMS package is missing its name, version or exports.');
  }

  const moduleRoot = join(root, 'modules');
  const folders = (await readdir(moduleRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !/^[_\.]/.test(entry.name))
    .map((entry) => entry.name).sort();
  const names = metadata.caraer.modules.map((module) => module.name).sort();
  if (JSON.stringify(folders) !== JSON.stringify(names)) {
    throw new Error('CMS package folders do not match the module inventory.');
  }

  const artifacts = {};
  for (const { name, kind } of metadata.caraer.modules) {
    if (!/^[a-z0-9_]+$/.test(name) || !MODULE_KINDS.includes(kind)) {
      throw new Error(`Invalid CMS module ${name} (kind ${kind}).`);
    }
    const modulePath = `./modules/${name}`;
    const astro = metadata.exports[`${modulePath}/index.astro`];
    const expectedPrefix = `${modulePath}/`;
    if (typeof astro !== 'string' || !astro.startsWith(expectedPrefix) ||
        !/^[\w.-]+\.astro$/.test(astro.slice(expectedPrefix.length))) {
      throw new Error(`Module ${name} must export an Astro entry from its own directory.`);
    }
    const entry = join(root, astro);
    const output = join(root, modulePath);
    if (!(await lstat(entry)).isFile() || relative(output, await realpath(entry)) !== astro.slice(expectedPrefix.length)) {
      throw new Error(`Module ${name} must use a regular Astro entry file.`);
    }

    // Website entries retain their original Astro exports and may use server-only APIs.
    if (kind !== 'preview' && kind !== 'dashboard') continue;
    const entries = await readdir(output);
    const sdk = entries.includes('module.tsx')
      && usesModuleSdk(await readFile(join(output, 'module.tsx'), 'utf8'));
    if (kind==='dashboard' && !sdk) throw new Error('Dashboard modules require an SDK entry.');
    const artifact = sdk ? await packageModule(output, kind) : await buildReactModule({
      root, entry, name, kind, output, identity: `${metadata.name}@${metadata.version}/${name}`,
    });
    artifacts[name] = artifact;
    const reactExport = `${modulePath}/${artifact.entry.path}`;
    metadata.exports[reactExport] = reactExport;
  }

  metadata.caraer.reactArtifacts = artifacts;
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n');
  return artifacts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: caraer-react-build <staged-package-directory>');
    const artifacts = await buildReactPackage(process.argv[2]);
    process.stdout.write(JSON.stringify(artifacts) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
