/**
 * Job Work Out's loss reasons for the demo (owner, 12 Dec 2026): why pieces or
 * fabric were rejected, damaged, lost or short at a job worker, and who pays.
 * Live gets its reasons by hand in Masters → Loss Reasons, never from here.
 * Used by seed-demo.ts and tools/seed-job-work-loss-reasons.ts.
 */
export const JOB_WORK_LOSS_REASONS = [
  // "At outside unit", so floor supervisors do not pick it for in-house work (12 Dec 2026).
  ['Workmanship fault at outside unit', 'VENDOR', 'PIECES'],
  ['Embroidery or print wrong or misplaced', 'VENDOR', 'PIECES'],
  ['Damaged in washing', 'VENDOR', 'BOTH'],
  ['Burn, hole or stain at job worker', 'VENDOR', 'BOTH'],
  ['Lost or short at job worker', 'VENDOR', 'BOTH'],
  ['Fabric fault', 'SUPPLIER', 'BOTH'],
  ['Wrong instructions from us', 'US', 'BOTH'],
  ['Damaged in transit', 'US', 'BOTH'],
] as const

/** Reasons renamed since they were first seeded: [was, now]. The seed tool renames them where they are. */
export const RENAMED_LOSS_REASONS = [['Stitching or workmanship fault', 'Workmanship fault at outside unit']] as const
