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
