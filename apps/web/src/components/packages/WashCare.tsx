import { printSymbols, WASH_SYMBOLS, type WashLine } from '@ld-erp/shared'

/**
 * Wash-care symbols for a retail label, in the shapes everyone knows: the tub,
 * the triangle, the square, the iron, the circle. Drawn as line SVG so they
 * print clean on a thermal label. Which one a wash care prints is set on its
 * option in Masters → Dropdown Lists → Wash care.
 */
export const WASH_CARE: Array<{ value: string; label: string }> = [
  { value: 'WASH_30', label: 'Machine wash 30°' },
  { value: 'WASH_40', label: 'Machine wash 40°' },
  { value: 'HAND_WASH', label: 'Hand wash' },
  { value: 'NO_WASH', label: 'Do not wash' },
  { value: 'NO_BLEACH', label: 'Do not bleach' },
  { value: 'TUMBLE_LOW', label: 'Tumble dry low' },
  { value: 'NO_TUMBLE', label: 'Do not tumble dry' },
  { value: 'LINE_DRY', label: 'Line dry' },
  { value: 'DRY_SHADE', label: 'Dry in shade' },
  { value: 'IRON_LOW', label: 'Iron low' },
  { value: 'IRON_MED', label: 'Iron medium' },
  { value: 'NO_IRON', label: 'Do not iron' },
  { value: 'DRY_CLEAN', label: 'Dry clean' },
  { value: 'NO_DRY_CLEAN', label: 'Do not dry clean' },
]

const S = { fill: 'none', stroke: '#000', strokeWidth: 1.6, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const }
const cross = <path d="M3 3 L21 21 M21 3 L3 21" {...S} />
const tub = <path d="M2 7 Q4.5 5 7 7 T12 7 T17 7 T22 7 L19.5 20 L4.5 20 Z" {...S} />
const iron = <path d="M3 18 L5 9 Q6 6 10 6 L17 6 Q20 6 21 9 L21 18 Z" {...S} />
const dot = (cx: number, cy: number) => <circle cx={cx} cy={cy} r={1.2} fill="#000" />
const font = { textAnchor: 'middle' as const, fontWeight: 700, fontFamily: 'Inter, Arial, sans-serif' }
// A gentle wash: the tub raised, with one bar under it (very gentle: two).
const tubUp = <path d="M2 5 Q4.5 3 7 5 T12 5 T17 5 T22 5 L19.5 17 L4.5 17 Z" {...S} />
const bars = (n: number) => <path d={n === 1 ? 'M4 20.5 L20 20.5' : 'M4 19.6 L20 19.6 M4 22.4 L20 22.4'} {...S} />
const triangle = <path d="M12 3 L22 20 L2 20 Z" {...S} />
const square = <rect x={3} y={3} width={18} height={18} {...S} />
const tumble = (
  <>
    {square}
    <circle cx={12} cy={12} r={6.5} {...S} />
  </>
)
const ring = <circle cx={12} cy={12} r={8.5} {...S} />
const letter = (l: string) => (
  <text x={12} y={15.5} fontSize={9} {...font}>
    {l}
  </text>
)

function Icon({ code }: { code: string }) {
  switch (code) {
    case 'WASH_30_GENTLE':
    case 'WASH_30_VERY_GENTLE':
    case 'WASH_40_GENTLE':
      return (
        <>
          {tubUp}
          <text x={12} y={14.8} fontSize={7.5} {...font}>
            {code === 'WASH_40_GENTLE' ? '40' : '30'}
          </text>
          {bars(code === 'WASH_30_VERY_GENTLE' ? 2 : 1)}
        </>
      )
    case 'WASH_50':
    case 'WASH_60':
    case 'WASH_95':
      return (
        <>
          {tub}
          <text x={12} y={17} fontSize={7.5} {...font}>
            {code.slice(5)}
          </text>
        </>
      )
    case 'NO_WRING':
      return (
        <>
          <path d="M3 8.5 Q8 8.5 12 12 Q16 15.5 21 15.5 M3 15.5 Q8 15.5 12 12 Q16 8.5 21 8.5 M3 8.5 L3 15.5 M21 8.5 L21 15.5" {...S} />
          {cross}
        </>
      )
    case 'BLEACH_ANY':
      return triangle
    case 'BLEACH_NON_CHLORINE':
      return (
        <>
          {triangle}
          <path d="M7.5 18 L11.5 10.5 M11.5 18 L15.5 10.5" {...S} />
        </>
      )
    case 'TUMBLE_NORMAL':
      return (
        <>
          {tumble}
          {dot(9.8, 12)}
          {dot(14.2, 12)}
        </>
      )
    case 'DRIP_DRY':
      return (
        <>
          {square}
          <path d="M8 6.5 L8 17.5 M12 6.5 L12 17.5 M16 6.5 L16 17.5" {...S} />
        </>
      )
    case 'DRY_FLAT':
      return (
        <>
          {square}
          <path d="M6.5 12 L17.5 12" {...S} />
        </>
      )
    case 'IRON_HIGH':
      return (
        <>
          {iron}
          {dot(8.5, 13.5)}
          {dot(12, 13.5)}
          {dot(15.5, 13.5)}
        </>
      )
    case 'NO_STEAM':
      return (
        <>
          <path d="M3 15 L5 7 Q6 4 10 4 L17 4 Q20 4 21 7 L21 15 Z" {...S} />
          <path d="M8.5 17.5 L15.5 22.5 M15.5 17.5 L8.5 22.5" {...S} />
        </>
      )
    case 'DRY_CLEAN_F':
      return (
        <>
          {ring}
          {letter('F')}
        </>
      )
    case 'DRY_CLEAN_GENTLE':
      return (
        <>
          <circle cx={12} cy={10.5} r={7.5} {...S} />
          <text x={12} y={13.7} fontSize={8} {...font}>
            P
          </text>
          <path d="M5 21.5 L19 21.5" {...S} />
        </>
      )
    case 'WET_CLEAN':
    case 'NO_WET_CLEAN':
      return (
        <>
          {ring}
          {letter('W')}
          {code === 'NO_WET_CLEAN' && cross}
        </>
      )
    case 'WASH_30':
    case 'WASH_40':
      return (
        <>
          {tub}
          <text x={12} y={17} textAnchor="middle" fontSize={7.5} fontWeight={700} fontFamily="Inter, Arial, sans-serif">
            {code === 'WASH_30' ? '30' : '40'}
          </text>
        </>
      )
    case 'HAND_WASH':
      return (
        <>
          {tub}
          <path d="M9 15 L9 11 M11 15 L11 10 M13 15 L13 10.5 M15 15 L15 12 M8.5 15 Q12 18 15.5 15" {...S} strokeWidth={1.2} />
        </>
      )
    case 'NO_WASH':
      return (
        <>
          {tub}
          {cross}
        </>
      )
    case 'NO_BLEACH':
      return (
        <>
          <path d="M12 3 L22 20 L2 20 Z" {...S} />
          <path d="M5 6 L19 20 M19 6 L5 20" {...S} />
        </>
      )
    case 'TUMBLE_LOW':
    case 'NO_TUMBLE':
      return (
        <>
          <rect x={3} y={3} width={18} height={18} {...S} />
          <circle cx={12} cy={12} r={6.5} {...S} />
          {code === 'TUMBLE_LOW' ? dot(12, 12) : cross}
        </>
      )
    case 'LINE_DRY':
      return (
        <>
          <rect x={3} y={3} width={18} height={18} {...S} />
          <path d="M12 6.5 L12 17.5" {...S} />
        </>
      )
    case 'DRY_SHADE':
      return (
        <>
          <rect x={3} y={3} width={18} height={18} {...S} />
          <path d="M3 9 L9 3 M3 14 L14 3" {...S} />
        </>
      )
    case 'IRON_LOW':
    case 'IRON_MED':
    case 'NO_IRON':
      return (
        <>
          {iron}
          {code === 'IRON_LOW' && dot(12, 13.5)}
          {code === 'IRON_MED' && (
            <>
              {dot(9.5, 13.5)}
              {dot(14.5, 13.5)}
            </>
          )}
          {code === 'NO_IRON' && cross}
        </>
      )
    case 'DRY_CLEAN':
    case 'NO_DRY_CLEAN':
      return (
        <>
          <circle cx={12} cy={12} r={8.5} {...S} />
          {code === 'DRY_CLEAN' ? (
            <text x={12} y={15.5} textAnchor="middle" fontSize={9} fontWeight={700} fontFamily="Inter, Arial, sans-serif">
              P
            </text>
          ) : (
            cross
          )}
        </>
      )
    default:
      return null
  }
}

/** One symbol, `size` square; nothing for a key not in the set. */
export function WashSymbol({ symbol, size }: { symbol: string; size: string }) {
  const known = WASH_SYMBOLS.find((w) => w.key === symbol)
  if (!known) return null
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-label={known.label}>
      <Icon code={symbol} />
    </svg>
  )
}

/** A style's wash care symbols in a row, in print order, each `size` square. */
export function WashCareIcons({ lines, size }: { lines: WashLine[]; size: string }) {
  const symbols = printSymbols(lines)
  if (!symbols.length) return null
  return (
    <div style={{ display: 'flex', gap: '0.8mm', alignItems: 'center' }}>
      {symbols.map((s) => (
        <WashSymbol key={s} symbol={s} size={size} />
      ))}
    </div>
  )
}
