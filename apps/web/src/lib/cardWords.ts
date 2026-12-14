import file from './card-words.json'

/**
 * The words printed on a work card or a lay sheet in the second language set in Settings →
 * Preferences → Paper cards (docs/16 §22). They are all in one file, card-words.json, to be corrected
 * there without a change of code (the owner, 14 Dec 2026). Only the card's own words: names of
 * reasons, styles and people print as they are kept.
 */
export type CardLanguage = keyof typeof file.languages
export type CardWord = keyof typeof file.words

/** The word in the second language, or nothing when none is set. */
export function second(word: CardWord, lang: string | null | undefined): string | null {
  if (!lang || !(lang in file.languages)) return null
  return (file.words[word] as Record<string, string>)[lang] || null
}
