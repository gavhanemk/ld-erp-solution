import { currentUser } from './api'

/*
 * A contractor's own login (docs/16 R35, R36): on a phone, it opens on My Work
 * and reaches only its own work and its own stickers. The API is the guard;
 * this keeps the screens from offering what it would refuse.
 */

/** Whether the person signed in is a contractor on their own login. */
export const isContractorLogin = () => Boolean((currentUser() as { contractorId?: string | null } | null)?.contractorId)

/** The pages a contractor's own login may open: My Work and a sticker's page. */
export const contractorMayOpen = (pathname: string) => pathname === '/my-work' || pathname.startsWith('/s/')
