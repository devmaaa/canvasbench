// Compares a participant's screenshot with the Canvas 2D reference. Pure
// functions on RGBA buffers, so the unit tests can feed synthetic images.
//
// Anti-aliasing differs between renderers, so single-pixel differences are
// expected on every edge. Two measures are robust to that and still catch
// missing or misplaced objects:
// - block difference: the image is cut into BLOCK×BLOCK device-pixel blocks and
//   the mean colour of each block is compared. Edge noise averages out inside a
//   block; a missing object shifts the block mean by its whole area.
// - ink ratio: pixels that differ clearly from the background, candidate over reference.

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface PixelDiff {
  width: number;
  height: number;
  /** Mean over all pixels of the largest absolute RGB channel difference, 0–255. */
  meanPixelDiff: number;
  /** Fraction of pixels whose largest channel difference exceeds 16 / 64. */
  pixelsOver16: number;
  pixelsOver64: number;
  /** Largest block-mean difference (largest channel), 0–255. */
  maxBlockDiff: number;
  /** Fraction of blocks whose mean differs by more than 8 / 16 / 32 in some channel. */
  blocksOver8: number;
  blocksOver16: number;
  blocksOver32: number;
  /** Ink pixels in the candidate divided by ink pixels in the reference. */
  inkRatio: number;
  referenceInkPixels: number;
  candidateInkPixels: number;
}

export const BLOCK = 16;

/** A pixel is ink when the sum of its channel distances to the background exceeds this. */
const INK_DISTANCE = 30;

export function parseHexColor(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function isInk(data: Uint8Array, offset: number, background: [number, number, number]): boolean {
  const distance = Math.abs(data[offset] - background[0]) + Math.abs(data[offset + 1] - background[1]) + Math.abs(data[offset + 2] - background[2]);
  return distance > INK_DISTANCE;
}

export function comparePixels(reference: RgbaImage, candidate: RgbaImage, backgroundHex: string): PixelDiff {
  if (reference.width !== candidate.width || reference.height !== candidate.height) {
    throw new Error(`Size mismatch: reference ${reference.width}×${reference.height}, candidate ${candidate.width}×${candidate.height}`);
  }
  const { width, height } = reference;
  const background = parseHexColor(backgroundHex);
  const blocksX = Math.ceil(width / BLOCK);
  const blocksY = Math.ceil(height / BLOCK);
  // Per block: sums of each channel for both images, and the pixel count.
  const sums = new Float64Array(blocksX * blocksY * 7);

  let diffTotal = 0;
  let over16 = 0;
  let over64 = 0;
  let referenceInk = 0;
  let candidateInk = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      let largest = 0;
      for (let channel = 0; channel < 3; channel++) {
        largest = Math.max(largest, Math.abs(reference.data[offset + channel] - candidate.data[offset + channel]));
      }
      diffTotal += largest;
      if (largest > 16) over16++;
      if (largest > 64) over64++;
      if (isInk(reference.data, offset, background)) referenceInk++;
      if (isInk(candidate.data, offset, background)) candidateInk++;

      const block = (Math.floor(y / BLOCK) * blocksX + Math.floor(x / BLOCK)) * 7;
      for (let channel = 0; channel < 3; channel++) {
        sums[block + channel] += reference.data[offset + channel];
        sums[block + 3 + channel] += candidate.data[offset + channel];
      }
      sums[block + 6] += 1;
    }
  }

  let maxBlockDiff = 0;
  let blocksOver8 = 0;
  let blocksOver16 = 0;
  let blocksOver32 = 0;
  const blockCount = blocksX * blocksY;
  for (let block = 0; block < blockCount; block++) {
    const base = block * 7;
    const count = sums[base + 6];
    let largest = 0;
    for (let channel = 0; channel < 3; channel++) {
      largest = Math.max(largest, Math.abs(sums[base + channel] - sums[base + 3 + channel]) / count);
    }
    maxBlockDiff = Math.max(maxBlockDiff, largest);
    if (largest > 8) blocksOver8++;
    if (largest > 16) blocksOver16++;
    if (largest > 32) blocksOver32++;
  }

  const pixels = width * height;
  return {
    width,
    height,
    meanPixelDiff: diffTotal / pixels,
    pixelsOver16: over16 / pixels,
    pixelsOver64: over64 / pixels,
    maxBlockDiff,
    blocksOver8: blocksOver8 / blockCount,
    blocksOver16: blocksOver16 / blockCount,
    blocksOver32: blocksOver32 / blockCount,
    inkRatio: referenceInk === 0 ? (candidateInk === 0 ? 1 : Number.POSITIVE_INFINITY) : candidateInk / referenceInk,
    referenceInkPixels: referenceInk,
    candidateInkPixels: candidateInk,
  };
}
