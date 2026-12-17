import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildReactModule } from '../build/react.mjs';

const studio = process.env.CARAER_PREVIEW_STUDIO;
const app = resolve('test/fixtures/react-module');

async function compile(root, name, kind) {
  const output = await mkdtemp(join(tmpdir(), 'caraer-react-test-'));
  const entry = join(root, 'src/app/modules', name, name + '.astro');
  const artifact = await buildReactModule({ root, entry, name, kind, output });
  const { createComponent } = await import(pathToFileURL(join(output, artifact.entry.path)).href);
  return { Component: createComponent(React), artifact, output };
}

test('compiles the existing Record Pill as a React component with its bound image', { skip: !studio }, async () => {
  const { Component, artifact, output } = await compile(studio, 'record_pill', 'preview');
  const html = renderToStaticMarkup(React.createElement(Component, {
    fields: { title_properties: ['Sam', 'Taylor'], image_property: 'https://assets.example.test/avatar.png' },
    rawFields: { image_property: 'photo' },
  }));
  assert.match(html, /Sam Taylor/);
  assert.match(html, /<img[^>]+src="https:\/\/assets\.example\.test\/avatar\.png"/);
  assert.equal(artifact.runtimeVersion, 1);
  assert.match(await readFile(join(output, artifact.styles[0].path), 'utf8'), /record-summary/);
  assert.doesNotMatch(html, /iframe/);
});

test('generates the same React contract for every module kind', async () => {
  for (const kind of ['section', 'form', 'page', 'preview', 'header', 'footer', 'cookie_banner']) {
    const { Component, artifact } = await compile(app, 'example', kind);
    assert.equal(artifact.kind, kind);
    assert.match(renderToStaticMarkup(React.createElement(Component, { fields: { title: 'From the package' } })), /From the package/);
  }
});

test('reports the source location of website-only APIs and scripts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caraer-react-source-'));
  const entry = join(root, 'src/app/modules/example/example.astro');
  await mkdir(dirname(entry), { recursive: true });
  for (const [source, expected] of [
    ['---\nconst value = Astro.locals.value;\n---\n<p>{value}</p>', /example\.astro:2.*Astro\.locals/],
    ['<script>console.log(1)</script>', /example\.astro:1.*<script>/],
  ]) {
    await writeFile(entry, source);
    await assert.rejects(() => buildReactModule({
      root, entry, name: 'example', kind: 'section', output: join(root, 'build'),
    }), expected);
  }
});

test('builds Detail and Flip Detail from the existing studio sources', { skip: !studio }, async () => {
  for (const name of ['record_detail', 'flip_detail']) {
    const { Component, artifact } = await compile(studio, name, 'preview');
    const html = renderToStaticMarkup(React.createElement(Component, {
      fields: { title_properties: ['North', 'Team'], subtitle_properties: ['Active'] },
      rawFields: {},
      module: { id: 'preview-1' },
    }));
    assert.match(html, /North Team/);
    assert.match(html, /Active/);
    assert.equal(artifact.styles.length, 1);
  }
});

test('an existing Astro module with generic JSON and TSX helpers remains runtime 1 on update', async () => {
  const { buildReactPackage } = await import('../build/package-react.mjs');
  const root = await mkdtemp(join(tmpdir(), 'legacy-update-'));
  const module = join(root, 'modules/example');
  await mkdir(module, { recursive: true });
  const astro = await readFile(join(app, 'src/app/modules/example/example.astro'), 'utf8');
  await writeFile(join(module, 'index.astro'), astro);
  await writeFile(join(module, 'module.json'), '{"render":"legacy"}');
  await writeFile(join(module, 'module.tsx'), 'export const helper = 5;');
  const manifest = { name: 'existing', version: '1.3.3',
    exports: {'./modules/example/index.astro':'./modules/example/index.astro'},
    caraer: {modules:[{name:'example',kind:'preview'}]} };
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
  const { example } = await buildReactPackage(root);
  assert.equal(example.runtimeVersion, 1);
  assert.equal(await readFile(join(module, 'index.astro'), 'utf8'), astro);
  const result = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(result.exports['./modules/example/index.astro'], manifest.exports['./modules/example/index.astro']);
  const { createComponent } = await import(pathToFileURL(join(module,example.entry.path)).href);
  assert.match(renderToStaticMarkup(React.createElement(createComponent(React),{fields:{title:'still works'}})), /still works/);
});

test('a mixed push preserves server-side Astro alongside old and new previews', async () => {
  const { buildReactPackage } = await import('../build/package-react.mjs');
  const root = await mkdtemp(join(tmpdir(), 'mixed-catalog-'));
  const modules = [{name:'banner',kind:'header'},{name:'pill',kind:'preview'},{name:'insights',kind:'preview'}];
  const exports = {};
  const serverOnly = '<script>customElement()</script>';
  for (const {name,kind} of modules) {
    const dir = join(root, 'modules', name);
    await mkdir(dir,{recursive:true});
    const entry = './modules/'+name+'/index.astro';
    exports[entry] = entry;
    await writeFile(join(dir, 'index.astro'),kind==='header'?serverOnly:'<span>Preview</span>');
  }
  await writeFile(join(root,'modules/insights/module.tsx'),
    'import {Card} from "@caraer/module-sdk"; export default <Card/>');
  await writeFile(join(root,'package.json'),JSON.stringify({name:'existing',version:'2.0.0',exports,caraer:{modules}}));
  const output = await buildReactPackage(root);
  assert.deepEqual(Object.keys(output).sort(),['insights','pill']);
  assert.equal(output.pill.runtimeVersion,1);
  assert.equal(output.insights.definition.mode,'native');
  assert.equal(await readFile(join(root,'modules/banner/index.astro'),'utf8'),serverOnly);
  const manifest = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  for (const path of Object.keys(exports)) assert.equal(manifest.exports[path],path);
});
