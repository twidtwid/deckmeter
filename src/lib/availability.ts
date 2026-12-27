export type AvailabilityReason =
  "no-focus" | "stale" | "unsupported-schema" | "not-exposed";

export type Availability<T> =
  | Readonly<{ state: "ready"; value: T; observedAt: number }>
  | Readonly<{
      state: "unavailable";
      reason: AvailabilityReason;
      observedAt: number;
    }>;

export function ready<T>(value: T, observedAt = Date.now()): Availability<T> {
  return { state: "ready", value, observedAt };
}

export function unavailable<T = never>(
  reason: AvailabilityReason,
  observedAt = Date.now(),
): Availability<T> {
  return { state: "unavailable", reason, observedAt };
}
