'use client'

import { useEffect, useState } from 'react'

/** Whether the screen is phone-sized (under 640 px wide), following it as it turns or resizes. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(false)
  useEffect(() => {
    const q = window.matchMedia('(max-width: 639px)')
    const set = () => setPhone(q.matches)
    set()
    q.addEventListener('change', set)
    return () => q.removeEventListener('change', set)
  }, [])
  return phone
}
