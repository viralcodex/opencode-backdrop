const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function graphemes(text: string): string[] {
  const result: string[] = []
  for (const segment of graphemeSegmenter.segment(text.normalize("NFC").toLocaleLowerCase())) {
    result.push(segment.segment)
  }
  return result
}

export function matchesSubsequence(title: string, query: string): boolean {
  const needle = graphemes(query.trim())
  if (needle.length === 0) {
    return true
  }
  const haystack = graphemes(title)
  let matched = 0
  for (const cluster of haystack) {
    if (cluster === needle[matched]) {
      matched++
      if (matched === needle.length) {
        return true
      }
    }
  }
  return false
}
