// Arabic-aware text search for the service catalog (FLW-NEW-02, matrix NEW-09). No search engine: the catalog is small
// and lives in the page, so a normalised "every word is found" match is enough.
//
// normalise() makes spellings that a reader sees as the same word compare equal:
//   - Unicode NFKC (Arabic presentation forms such as the lam-alef ligature become plain letters), then lower-case
//   - no tashkeel (fatha, damma, kasra, tanween, shadda, sukun, superscript alef, Quranic marks) and no tatweel (ـ)
//   - alef forms أ إ آ ٱ -> ا ; alef maqsura ى -> ي ; ta marbuta ة -> ه ; hamza on waw/ya ؤ -> و , ئ -> ي
//   - Arabic-Indic and Eastern Arabic-Indic digits -> 0-9
//   - runs of spaces -> one space, trimmed

const MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED]/g;
const TATWEEL = /\u0640/g;
const ALEF = /[\u0623\u0625\u0622\u0671]/g; // أ إ آ ٱ
const ARABIC_DIGITS = /[\u0660-\u0669]/g; // ٠-٩
const EASTERN_DIGITS = /[\u06F0-\u06F9]/g; // ۰-۹

export function normalise(input: string | null | undefined): string {
  if (!input) return '';
  return String(input)
    .normalize('NFKC')
    .toLowerCase()
    .replace(MARKS, '')
    .replace(TATWEEL, '')
    .replace(ALEF, '\u0627')
    .replace(/\u0649/g, '\u064A') // ى -> ي
    .replace(/\u0629/g, '\u0647') // ة -> ه
    .replace(/\u0624/g, '\u0648') // ؤ -> و
    .replace(/\u0626/g, '\u064A') // ئ -> ي
    .replace(ARABIC_DIGITS, d => String(d.charCodeAt(0) - 0x0660))
    .replace(EASTERN_DIGITS, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when every word of the query is found in the (already normalised) text. An empty query matches everything. */
export function matches(normalisedText: string, query: string): boolean {
  const words = normalise(query).split(' ').filter(Boolean);
  return words.every(w => normalisedText.includes(w));
}

type Pair = readonly [string, string];
type Searchable = {group: string; name: Pair; desc: Pair; stack: readonly string[]};

/** One normalised text per service: name and short description in English and Arabic, the stack tags, and the group
 *  name in both languages, so one query (in either language, any spelling) searches all of them at once. */
export function serviceText(s: Searchable, groupNames: Record<string, Pair | undefined>): string {
  const g = groupNames[s.group];
  return normalise([...s.name, ...s.desc, ...s.stack, s.group, ...(g || [])].join(' '));
}

export function searchServices<T extends Searchable>(list: readonly T[], groupNames: Record<string, Pair | undefined>, query: string): T[] {
  if (!normalise(query)) return [...list];
  return list.filter(s => matches(serviceText(s, groupNames), query));
}
