import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DIST_DIR = join(ROOT, 'dist');
export const CACHE_DIR = join(ROOT, '.cache');
export const SCENES_DIR = join(CACHE_DIR, 'scenes');
export const RESULTS_DIR = join(ROOT, 'results');
export const BUILD_INFO_PATH = join(DIST_DIR, 'build-info.json');
