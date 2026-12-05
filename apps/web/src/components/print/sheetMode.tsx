'use client'

import { createContext, useContext } from 'react'

/**
 * Where a document sheet is being drawn (5 Dec 2026).
 *
 * `print`, on its own print page: the toolbar above it (Print, Save PDF, back
 * to the list), and the A4 page rules that put the footer and "Page n of N"
 * in the paper's margin.
 *
 * `preview`, inside the window a purchase form opens before it saves: the
 * same sheet, drawn by the same component from the same figures, with none of
 * the print page's chrome. Nothing has been saved yet, so there is nothing to
 * print, and the page rules must not reach the screen behind the window.
 *
 * A document component never reads this itself: DocumentSheet does, so each
 * printed document and its preview stay one piece of code.
 */
export type SheetMode = 'print' | 'preview'

const SheetModeContext = createContext<SheetMode>('print')

export const SheetModeProvider = SheetModeContext.Provider

export function useSheetMode(): SheetMode {
  return useContext(SheetModeContext)
}
