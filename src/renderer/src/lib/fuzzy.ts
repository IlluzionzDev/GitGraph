/** Scores how well `query` matches `text` as an ordered set of characters. Null means no match. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, '')
  const t = text.toLowerCase()
  if (!q) return 0
  const exact = t.indexOf(query.toLowerCase().trim())
  if (exact !== -1) return 1000 - exact - t.length * 0.1
  let score = 0
  let position = -1
  for (const char of q) {
    const next = t.indexOf(char, position + 1)
    if (next === -1) return null
    if (next === position + 1) score += 8
    if (next === 0 || /[\s/\-_.:]/.test(t[next - 1]!)) score += 6
    score -= Math.min(next - position, 10) * 0.5
    position = next
  }
  return score - t.length * 0.1
}
