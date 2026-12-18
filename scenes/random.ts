// xorshift32 generators. The arithmetic must stay exactly as written: the
// committed manifest digests depend on every bit of it.

export const SCENE_SEED = 0x4b544156;

export type Random = () => number;

/** Returns a generator of floats in [0, 1). */
export function xorshift(seed: number): Random {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

/**
 * A separate stream for each path, so adding or changing one path never shifts
 * the random numbers of any other.
 */
export function pathRandom(index: number, seed: number = SCENE_SEED): Random {
  return xorshift((seed ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0);
}
