import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { build } from 'esbuild';
import { decodeHTML } from 'entities';
import { compileAstro } from './astro-react.mjs';

export const runtimeVersion = 1;

function digest(content, algorithm = 'sha256', encoding = 'hex') {
  return createHash(algorithm).update(content).digest(encoding);
}

function asset(path, bytes) {
  return {
    path,
    sha256: digest(bytes),
    integrity: `sha384-${digest(bytes, 'sha384', 'base64')}`,
  };
}

function inside(path, parent) {
  const segment = relative(parent, path);
  return segment !== '..' && !segment.startsWith('../') && !isAbsolute(segment);
}

const image = `
export default function CaraerImage({src, alt='', width, height, loading='lazy', fetchpriority, sizes, class: className, ...attrs}) {
  if (typeof src !== 'string' || !/^https:\\/\\//i.test(src)) return null;
  const svg = src.split('?')[0].toLowerCase().endsWith('.svg');
  return __caraerReact.createElement('img', {
    ...attrs, src, alt, className, loading, decoding: 'async', sizes,
    ...(svg ? {} : {width, height}), fetchPriority: fetchpriority,
  });
}
`;

export async function buildReactModule({ root, entry, name, kind, output, identity = name }) {
  root = await realpath(root);
  entry = await realpath(entry);
  if (!inside(entry, root)) throw new Error(`Module ${name} is outside the package.`);
  const rootStyle = digest(identity).slice(0, 20);
  const stylesByPath = new Map();
  const plugin = {
    name: 'caraer-astro-react',
    setup(builder) {
      builder.onResolve({ filter: /^@caraer\/cms-runtime\/CaraerImage\.astro$/ }, () => ({
        path: 'image', namespace: 'caraer-runtime',
      }));
      builder.onResolve({ filter: /^react(?:\/jsx(?:-dev)?-runtime)?$/ }, (args) => ({
        path: args.path, namespace: 'caraer-runtime',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'caraer-runtime' }, ({ path }) => {
        if (path === 'image') return { contents: image };
        if (path === 'react') return { contents: 'module.exports = __caraerReact;' };
        return { contents: `
          export const Fragment = __caraerReact.Fragment;
          export function jsx(type, props, key) {
            return __caraerReact.createElement(type, key === undefined ? props : {...props, key});
          }
          export const jsxs = jsx;
          export const jsxDEV = jsx;
        ` };
      });
      builder.onLoad({ filter: /\.astro$/, namespace: 'file' }, async ({ path }) => {
        try {
          const real = await realpath(path);
          if (!inside(real, root)) throw new Error('Astro imports must use files in the module package or a Caraer runtime adapter.');
          const file = relative(root, real);
          const source = await readFile(real, 'utf8');
          const compiled = await compileAstro(source, file, rootStyle, decodeHTML);
          if (compiled.css) stylesByPath.set(file, { contents: compiled.css, resolveDir: dirname(real) });
          return {
            contents: (compiled.css ? `import ${JSON.stringify('caraer-style:' + file)};\n` : '') + compiled.code,
            loader: 'tsx',
            resolveDir: dirname(real),
          };
        } catch (error) {
          return { errors: [{ text: String(error.message) }] };
        }
      });
      builder.onResolve({ filter: /^caraer-style:/ }, (args) => ({
        path: args.path.slice('caraer-style:'.length), namespace: 'caraer-style',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'caraer-style' }, (args) => ({
        ...stylesByPath.get(args.path), loader: 'css',
      }));
    },
  };

  let result;
  try {
    result = await build({
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      write: false,
      logLevel: 'silent',
      outfile: join(resolve(output), 'index.react.js'),
      globalName: '__caraerCompiled',
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      jsxFactory: '__caraerReact.createElement',
      jsxFragment: '__caraerReact.Fragment',
      legalComments: 'inline',
      tsconfigRaw: { compilerOptions: {} },
      define: { 'process.env.NODE_ENV': '"production"' },
      loader: { '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl' },
      plugins: [plugin],
    });
  } catch (error) {
    throw new Error(`React build for ${name}: ${error.errors?.map(({ text, location }) =>
      location ? `${location.file}:${location.line}: ${text}` : text
    ).join('\n') ?? error.message}`);
  }
  const compiled = result.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const js = `
export function createComponent(__caraerReact) {
  ${compiled}
  const ApplicationModule = __caraerCompiled.default;
  return function CaraerPublishedModule(props) {
    return __caraerReact.createElement('div', {'data-caraer-module': ${JSON.stringify(rootStyle)}},
      __caraerReact.createElement(ApplicationModule, props));
  };
}
globalThis.__caraerRegisterReactModule?.(import.meta.url, createComponent);
`;
  await mkdir(output, { recursive: true });
  const entryAsset = asset('index.react.js', js);
  await writeFile(join(output, entryAsset.path), js);
  const styles = [];
  for (const style of result.outputFiles.filter((file) => file.path.endsWith('.css'))) {
    const descriptor = asset('index.react.css', style.contents);
    await writeFile(join(output, descriptor.path), style.contents);
    styles.push(descriptor);
  }
  return { runtimeVersion, kind, entry: entryAsset, styles };
}
