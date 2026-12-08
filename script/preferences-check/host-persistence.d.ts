declare module "@opencode-host-persistence" {
  import type { Schema } from "effect"

  export const Persistence: {
    withInitial<S extends Schema.ConstraintCodec<object, unknown>>(schema: S, initial: S["Type"]): S
  }
}
