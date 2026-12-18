// Prints pixel-check and operation-verification records as a table.

import type { PixelRecord } from './screenshots.ts';

function percent(value: number): string {
  return `${(value * 100).toFixed(3)}%`.padStart(9);
}

export function printRecords(records: PixelRecord[]): void {
  console.log('scene   state          variant              maxBlock  blocks>16  ink ratio  mean diff | moved checked failed worst fewest outside | return');
  for (const record of records) {
    const head = `${record.scene.padEnd(7)} ${record.view.padEnd(14)} ${record.variant.padEnd(20)}`;
    const diff = record.diff;
    const reference = diff
      ? `${diff.maxBlockDiff.toFixed(1).padStart(8)} ${percent(diff.blocksOver16)}  ${diff.inkRatio.toFixed(4).padStart(9)}  ${diff.meanPixelDiff.toFixed(3).padStart(9)}`
      : '  no comparison                         ';
    const motion = record.motion
      ? `${String(record.motion.movedNodes).padStart(5)} ${String(record.motion.checkedNodes).padStart(7)} ${String(record.motion.failedNodes.length).padStart(6)} ${(record.motion.worstNodeMismatch * 100).toFixed(1).padStart(5)}% ${String(record.motion.fewestInformativePixels ?? '—').padStart(6)} ${String(record.motion.outsideChangedPixels).padStart(7)}/${record.motion.outsideMaxDiff}`
      : ''.padEnd(46);
    const same = record.same ? `${record.same.changedPixels}/${record.same.maxDiff}` : '';
    const status = record.qualification.passed ? '' : `  FAIL ${record.qualification.failures.join('; ')}`;
    console.log(`${head} ${reference} | ${motion} | ${same}${status}`);
  }
}
