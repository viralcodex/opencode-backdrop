import { expect, test } from "bun:test"
import { createConcurrencyLimiter } from "./limiter"
import { expectRejection } from "../test-utils"

test("limits concurrency and runs queued tasks in FIFO order", async () => {
  const limiter = createConcurrencyLimiter(1)
  const gate1 = Promise.withResolvers<string>()
  const gate2 = Promise.withResolvers<string>()
  const order: string[] = []

  const first = limiter.run(async () => {
    order.push("start:1")
    const result = await gate1.promise
    order.push("end:1")
    return result
  })
  const second = limiter.run(async () => {
    order.push("start:2")
    const result = await gate2.promise
    order.push("end:2")
    return result
  })

  await Promise.resolve()
  expect(order).toEqual(["start:1"])

  gate1.resolve("one")
  expect(await first).toBe("one")
  await Promise.resolve()
  expect(order).toEqual(["start:1", "end:1", "start:2"])

  gate2.resolve("two")
  expect(await second).toBe("two")
  expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"])
})

test("aborts a queued waiter without blocking subsequent waiters", async () => {
  const limiter = createConcurrencyLimiter(1)
  const blocker = Promise.withResolvers<undefined>()
  const controller = new AbortController()
  let cancelledRan = false

  const active = limiter.run(() => blocker.promise)
  const queued = limiter.run(() => {
    cancelledRan = true
    return Promise.resolve("never")
  }, controller.signal)
  const after = limiter.run(() => Promise.resolve("after"))

  controller.abort()
  await expectRejection(queued)
  expect(cancelledRan).toBe(false)

  blocker.resolve(undefined)
  await active
  expect(await after).toBe("after")
})

test("rejects excess queued requests when maxQueue is reached", async () => {
  const limiter = createConcurrencyLimiter(1, { maxQueue: 1 })
  const blocker = Promise.withResolvers<undefined>()

  const active = limiter.run(() => blocker.promise)
  const queued = limiter.run(() => Promise.resolve("queued"))
  await expectRejection(limiter.run(() => Promise.resolve("overflow")), "media.busy")

  blocker.resolve(undefined)
  await active
  expect(await queued).toBe("queued")
})
