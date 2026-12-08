import { expect, test } from "bun:test"
import { expectRejection } from "./test-utils"

test("expectRejection fails when given a resolved promise", async () => {
  let failed = false
  try {
    await expectRejection(Promise.resolve("NOT AN ERROR"), "folders.notDirectory")
  } catch (error) {
    failed = error instanceof Error && error.message.includes("resolved with NOT AN ERROR")
  }
  expect(failed).toBe(true)
})

test("expectRejection fails when rejection message does not match expected substring", async () => {
  let failed = false
  try {
    await expectRejection(Promise.reject(new Error("different")), "folders.notDirectory")
  } catch (error) {
    failed = error instanceof Error && error.message.includes('to contain "folders.notDirectory"')
  }
  expect(failed).toBe(true)
})

test("expectRejection returns the rejection error when it matches", async () => {
  const error = await expectRejection(Promise.reject(new Error("folders.notDirectory")), "folders.notDirectory")
  expect(error.message).toBe("folders.notDirectory")
})
