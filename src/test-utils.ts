export async function expectRejection(promise: Promise<unknown>, expectedText?: string): Promise<Error> {
  let settled: { ok: true; value: unknown } | { ok: false; error: unknown }
  try {
    settled = { ok: true, value: await promise }
  } catch (error) {
    settled = { ok: false, error }
  }
  if (settled.ok) {
    throw new Error(`Expected promise to reject, but it resolved with ${String(settled.value)}`)
  }
  const error = settled.error instanceof Error ? settled.error : new Error(String(settled.error))
  if (expectedText !== undefined && !error.message.includes(expectedText)) {
    throw new Error(`Expected rejection message "${error.message}" to contain "${expectedText}"`)
  }
  return error
}
