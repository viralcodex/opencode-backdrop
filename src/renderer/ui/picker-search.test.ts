import { expect, test } from "bun:test"
import { matchesSubsequence } from "./picker-search"

test("matches picker queries as trimmed case-insensitive subsequences including emoji and Unicode normalization", () => {
  expect(matchesSubsequence("Koi Pond", "")).toBe(true)
  expect(matchesSubsequence("Koi Pond", "   ")).toBe(true)
  expect(matchesSubsequence("Koi Pond", " pd ")).toBe(true)
  expect(matchesSubsequence("Koi Pond", "KOIP")).toBe(true)
  expect(matchesSubsequence("🌊 Ocean", "🌊")).toBe(true)
  expect(matchesSubsequence("🌊 Ocean", "🌊cn")).toBe(true)
  expect(matchesSubsequence("Cafe\u0301", "café")).toBe(true)
  expect(matchesSubsequence("Koi Pond", "dp")).toBe(false)
  expect(matchesSubsequence("Koi Pond", "pond!")).toBe(false)
})
