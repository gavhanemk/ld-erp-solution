import { redirect } from 'next/navigation'

/** The old address of the register: Sampling opens on Sample Requests now. */
export default function SamplingPage() {
  redirect('/sampling/requests')
}
