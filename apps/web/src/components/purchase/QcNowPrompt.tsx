'use client'

import { ClipboardCheck } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'

/**
 * Asked straight after a goods receipt is saved: check the goods now?
 *
 * The quality check is a separate step done after the receipt, and nothing
 * used to say so — the receipt saved, the screen moved on, and the check was
 * forgotten. Rejected pieces then sat in the store as good stock, free to be
 * issued to production. This puts the step in front of the person who has
 * just counted the goods in.
 *
 * "Later" is a real answer: the receipt then shows "QC pending" in the list
 * until somebody checks it. The ERP's own window (FormFrame), like every other
 * (owner, 11 Dec 2026).
 */
export function QcNowPrompt({
  grnNumber,
  onCheck,
  onLater,
}: {
  grnNumber: string
  onCheck: () => void
  onLater: () => void
}) {
  return (
    <FormFrame
      icon={ClipboardCheck}
      title={`Quality check ${grnNumber}`}
      subtitle="The goods are in stock."
      onClose={onLater}
      width="max-w-lg"
      primaryInHeader={false}
      footer={
        <button type="button" className="btn-secondary" onClick={onLater}>
          Later
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={onCheck} autoFocus>
          <ClipboardCheck size={15} /> Do quality check now
        </button>
      }
    >
      <div className="space-y-2 px-1 py-1">
        <p className="text-foreground text-sm">
          Check them now, so anything rejected is held back and cannot be issued to production by mistake.
        </p>
        <p className="text-muted-foreground text-xs">Later: the receipt shows “QC pending” in the list until somebody checks it.</p>
      </div>
    </FormFrame>
  )
}
