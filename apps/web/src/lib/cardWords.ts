/**
 * The words printed on a work card or a lay sheet, in English and the second language set in
 * Settings → Preferences → Paper cards (docs/16 §22). Only the card's own words: names of reasons,
 * styles and people print as they are kept.
 */
export type CardLanguage = 'hi' | 'mr' | 'gu'

const WORDS = {
  bundle: { hi: 'बंडल', mr: 'बंडल', gu: 'બંડલ' },
  size: { hi: 'साइज़', mr: 'साइज', gu: 'સાઇઝ' },
  sent: { hi: 'भेजे', mr: 'पाठवले', gu: 'મોકલ્યા' },
  received: { hi: 'प्राप्त', mr: 'मिळाले', gu: 'મળ્યા' },
  done: { hi: 'पूर्ण', mr: 'पूर्ण', gu: 'પૂર્ણ' },
  alter: { hi: 'सुधार', mr: 'दुरुस्ती', gu: 'સુધારો' },
  damaged: { hi: 'खराब', mr: 'खराब', gu: 'ખરાબ' },
  short: { hi: 'कम', mr: 'कमी', gu: 'ઓછા' },
  reasonNo: { hi: 'कारण क्र.', mr: 'कारण क्र.', gu: 'કારણ નં.' },
  dateBack: { hi: 'वापसी तिथि', mr: 'परत तारीख', gu: 'પરત તારીખ' },
  total: { hi: 'कुल', mr: 'एकूण', gu: 'કુલ' },
  reasons: { hi: 'कारण', mr: 'कारणे', gu: 'કારણો' },
  contractorSign: { hi: 'ठेकेदार के हस्ताक्षर या अंगूठा', mr: 'ठेकेदाराची सही किंवा अंगठा', gu: 'કોન્ટ્રાક્ટરની સહી અથવા અંગૂઠો' },
  supervisorSign: { hi: 'सुपरवाइज़र के हस्ताक्षर', mr: 'सुपरवायझरची सही', gu: 'સુપરવાઇઝરની સહી' },
  workDate: { hi: 'काम की तिथि', mr: 'कामाची तारीख', gu: 'કામની તારીખ' },
  roll: { hi: 'रोल', mr: 'रोल', gu: 'રોલ' },
  plies: { hi: 'परतें', mr: 'थर', gu: 'પડ' },
  endBit: { hi: 'बचा कपड़ा', mr: 'उरलेले कापड', gu: 'બચેલું કાપડ' },
  pieces: { hi: 'पीस', mr: 'नग', gu: 'પીસ' },
  cutterSign: { hi: 'कटर के हस्ताक्षर या अंगूठा', mr: 'कटरची सही किंवा अंगठा', gu: 'કટરની સહી અથવા અંગૂઠો' },
} as const

export type CardWord = keyof typeof WORDS

/** The word in the second language, or nothing when none is set. */
export function second(word: CardWord, lang: string | null | undefined): string | null {
  if (lang !== 'hi' && lang !== 'mr' && lang !== 'gu') return null
  return WORDS[word][lang]
}
