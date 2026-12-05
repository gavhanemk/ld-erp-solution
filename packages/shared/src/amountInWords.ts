/**
 * Writes a rupee amount the way an Indian invoice does — lakh and crore, not
 * millions, and always ending in "Only".
 */
export function amountInWords(amount: number): string {
  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
    'Eighteen', 'Nineteen',
  ]
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

  const twoDigit = (n: number): string => {
    if (n < 20) return ones[n]
    return `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`
  }

  const threeDigit = (n: number): string => {
    const hundred = Math.floor(n / 100)
    const rest = n % 100
    return [
      hundred ? `${ones[hundred]} Hundred` : '',
      rest ? twoDigit(rest) : '',
    ]
      .filter(Boolean)
      .join(' ')
  }

  const whole = Math.floor(Math.abs(amount))
  const paise = Math.round((Math.abs(amount) - whole) * 100)

  if (whole === 0 && paise === 0) return 'Rupees Zero Only'

  // Indian grouping: crore, lakh, thousand, then the last three digits.
  const parts: string[] = []
  const crore = Math.floor(whole / 10000000)
  const lakh = Math.floor((whole % 10000000) / 100000)
  const thousand = Math.floor((whole % 100000) / 1000)
  const remainder = whole % 1000

  if (crore) parts.push(`${threeDigit(crore)} Crore`)
  if (lakh) parts.push(`${threeDigit(lakh)} Lakh`)
  if (thousand) parts.push(`${threeDigit(thousand)} Thousand`)
  if (remainder) parts.push(threeDigit(remainder))

  const rupees = parts.join(' ')
  const sign = amount < 0 ? 'Minus ' : ''

  return paise > 0
    ? `${sign}Rupees ${rupees} and ${twoDigit(paise)} Paise Only`
    : `${sign}Rupees ${rupees} Only`
}
