// npm run build: generates the scene files, checks them against the manifest,
// builds the page for production and records each adapter's bundle size.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { registry } from '../adapters/registry.ts';
import { ensureSceneFiles } from '../scenes/files.ts';
import { BUILD_INFO_PATH, DIST_DIR, ROOT, SCENES_DIR } from './paths.ts';

interface ManifestChunk {
  file: string;
  src?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
}

type ViteManifest = Record<string, ManifestChunk>;

export interface BundleSize {
  /** Files reachable through static imports: what must load before the adapter can run. */
  files: string[];
  rawBytes: number;
  gzipBytes: number;
  /** Files the adapter may load later through its own dynamic imports (for Pixi, renderer and extension chunks). */
  lazyFiles: string[];
  lazyRawBytes: number;
  lazyGzipBytes: number;
}

export interface BuildInfo {
  builtAt: string;
  vite: string;
  entry: BundleSize;
  adapters: Record<string, BundleSize>;
}

function fileSizes(files: Iterable<string>): { rawBytes: number; gzipBytes: number } {
  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of files) {
    const bytes = readFileSync(join(DIST_DIR, file));
    rawBytes += bytes.length;
    gzipBytes += gzipSync(bytes, { level: 9 }).length;
  }
  return { rawBytes, gzipBytes };
}

/** Chunk keys reachable from `start` through static imports only. */
function staticClosure(manifest: ViteManifest, start: string): Set<string> {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const key = stack.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    stack.push(...(manifest[key].imports ?? []));
  }
  return seen;
}

/** Chunk keys reachable from `start` through any import, static or dynamic. */
function fullClosure(manifest: ViteManifest, start: string): Set<string> {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const key = stack.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    stack.push(...(manifest[key].imports ?? []), ...(manifest[key].dynamicImports ?? []));
  }
  return seen;
}

function describeBundle(manifest: ViteManifest, start: string, alreadyLoaded: Set<string>): BundleSize {
  const eager = [...staticClosure(manifest, start)].filter((key) => !alreadyLoaded.has(key));
  const lazy = [...fullClosure(manifest, start)].filter((key) => !alreadyLoaded.has(key) && !eager.includes(key));
  const files = eager.map((key) => manifest[key].file).sort();
  const lazyFiles = lazy.map((key) => manifest[key].file).sort();
  const eagerSize = fileSizes(files);
  const lazySize = fileSizes(lazyFiles);
  return { files, ...eagerSize, lazyFiles, lazyRawBytes: lazySize.rawBytes, lazyGzipBytes: lazySize.gzipBytes };
}

async function main(): Promise<void> {
  for (const check of ensureSceneFiles(SCENES_DIR)) {
    if (!check.matches) {
      throw new Error(`Scene ${check.name} does not match the manifest`);
    }
  }

  await build({
    root: join(ROOT, 'harness'),
    configFile: false,
    mode: 'production',
    logLevel: 'warn',
    build: {
      outDir: DIST_DIR,
      emptyOutDir: true,
      minify: true,
      sourcemap: false,
      manifest: true,
      target: 'es2023',
      // Large adapter chunks are expected; the warning adds nothing here.
      chunkSizeWarningLimit: 4096,
      rolldownOptions: {
        output: {
          chunkFileNames(chunk) {
            const adapter = chunk.facadeModuleId?.match(/adapters\/([^/]+)\/adapter\.ts$/);
            return adapter ? `assets/adapter-${adapter[1]}-[hash].js` : 'assets/[name]-[hash].js';
          },
        },
      },
    },
  });

  const manifest = JSON.parse(readFileSync(join(DIST_DIR, '.vite', 'manifest.json'), 'utf8')) as ViteManifest;
  const entryKey = Object.keys(manifest).find((key) => manifest[key].isEntry);
  if (!entryKey) {
    throw new Error('No entry chunk in the Vite manifest');
  }
  const entryChunks = staticClosure(manifest, entryKey);
  const adapters: Record<string, BundleSize> = {};
  for (const name of Object.keys(registry)) {
    const key = `../adapters/${name}/adapter.ts`;
    if (!manifest[key]) {
      throw new Error(`No chunk for adapter ${name} (looked for ${key})`);
    }
    adapters[name] = describeBundle(manifest, key, entryChunks);
  }
  const vitePackage = JSON.parse(readFileSync(join(ROOT, 'node_modules', 'vite', 'package.json'), 'utf8')) as { version: string };
  const info: BuildInfo = {
    builtAt: new Date().toISOString(),
    vite: vitePackage.version,
    entry: describeBundle(manifest, entryKey, new Set()),
    adapters,
  };
  writeFileSync(BUILD_INFO_PATH, JSON.stringify(info, null, 2) + '\n');

  console.log(`entry      ${info.entry.rawBytes} B raw, ${info.entry.gzipBytes} B gzip`);
  for (const [name, size] of Object.entries(adapters)) {
    console.log(`${name.padEnd(10)} ${size.rawBytes} B raw, ${size.gzipBytes} B gzip; lazy: ${size.lazyRawBytes} B raw, ${size.lazyGzipBytes} B gzip`);
  }
}

await main();
