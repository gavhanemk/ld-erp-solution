/**
 * Kept out of the browser's address autofill. Chrome ignores
 * autocomplete="off" for addresses, so a saved address offered on one box
 * filled the name, phone, email and state codes of a master in one click
 * (19 Dec 2026). A value Chrome does not recognise makes it leave the box
 * alone.
 */
export const NO_AUTOFILL = 'ld-no-autofill'
