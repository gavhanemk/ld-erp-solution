/**
 * Whether what comes back on a job work order waits for QC ("To inspect", grade Q).
 *
 * An order's own job work (made from a manufacturing order, `moScope` set — job work design Part 4, 1 Jan 2027) is
 * always inspected, whatever its own setting: nothing a job worker sends back on it is usable before QC. Every other
 * order follows its own `inspectionRequired`, as before.
 */
export const isInspected = (o: { inspectionRequired: boolean; moScope?: string | null } | null | undefined) => !!o && (o.inspectionRequired || o.moScope != null)
