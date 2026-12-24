/*
 * Who may do what on the production floor beyond their screen rights, by role (24 Dec 2026, the owner).
 */

/** Replace rejected pieces (cut them again): the production manager, Operations, the Store Manager and the admins. */
export const REPLACE_CUT_ROLES = ['Production Manager', 'Operations', 'Store Manager', 'Admin', 'Super Admin'] as const

/** Whether a role may replace rejected pieces. Anyone with production approval may too (checked beside this). */
export const mayReplaceCutRole = (role: string | null | undefined) => !!role && (REPLACE_CUT_ROLES as readonly string[]).includes(role)

/** The roles, in words, for a message: "a production manager, Operations, the Store Manager or an admin". */
export const REPLACE_CUT_WHO = 'a production manager, Operations, the Store Manager or an admin'
