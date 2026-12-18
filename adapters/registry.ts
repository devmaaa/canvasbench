// Adding a participant: create adapters/<name>/adapter.ts and info.json, then add one line here.
// Each loader is a dynamic import, so the production build puts every adapter in
// its own chunk and a page loads only the library it measures.

import type { AdapterModule, Backend } from './contract.ts';

export interface RegistryEntry {
  backends: Backend[];
  load: () => Promise<AdapterModule>;
}

export const registry: Record<string, RegistryEntry> = {
  canvas2d: { backends: ['canvas2d'], load: () => import('./canvas2d/adapter.ts') },
  pixi: { backends: ['webgpu', 'webgl'], load: () => import('./pixi/adapter.ts') },
  konva: { backends: ['canvas2d'], load: () => import('./konva/adapter.ts') },
};

/** The participant every pixel comparison and every table is measured against. */
export const REFERENCE_VARIANT = 'canvas2d:canvas2d';

/** "pixi:webgl" → ["pixi", "webgl"]. */
export function parseVariant(id: string): { participant: string; backend: Backend } {
  const [participant, backend] = id.split(':');
  const entry = registry[participant];
  if (!entry) {
    throw new Error(`Unknown participant "${participant}". Known: ${Object.keys(registry).join(', ')}`);
  }
  if (!entry.backends.includes(backend as Backend)) {
    throw new Error(`${participant} has no backend "${backend}". It has: ${entry.backends.join(', ')}`);
  }
  return { participant, backend: backend as Backend };
}

/** Expands "pixi" to every backend of pixi; keeps "pixi:webgl" as is. */
export function expandVariants(list: string[]): string[] {
  const variants: string[] = [];
  for (const item of list) {
    if (item.includes(':')) {
      parseVariant(item);
      variants.push(item);
      continue;
    }
    const entry = registry[item];
    if (!entry) {
      throw new Error(`Unknown participant "${item}". Known: ${Object.keys(registry).join(', ')}`);
    }
    for (const backend of entry.backends) {
      variants.push(`${item}:${backend}`);
    }
  }
  return variants;
}

export function allVariants(): string[] {
  return expandVariants(Object.keys(registry));
}

/**
 * A/A control: one variant measured under two row labels, "konva:canvas2d+a"
 * and "konva:canvas2d+b". The two rows run the same code, so every difference
 * the summary marks between them is a false mark.
 */
export function aaLabels(variant: string): [string, string] {
  if (!variant.includes(':')) throw new Error(`--aa needs one participant:backend pair, such as konva:canvas2d; got "${variant}"`);
  parseVariant(variant);
  return [`${variant}+a`, `${variant}+b`];
}

