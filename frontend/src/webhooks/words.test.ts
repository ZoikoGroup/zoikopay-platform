import { describe, expect, it } from "vitest";
import type { DeliveryStatus } from "./api";
import { limitWords } from "./words";

/**
 * A delivery's limit in the right tense: a delivered or retrying delivery
 * never reads as given up (the endpoint page once said "Given up at" for all).
 */
describe("limitWords", () => {
  const expires = "2026-12-24T08:00:00.000Z";
  const completed = "2026-12-23T09:30:00.000Z";
  const at = (status: DeliveryStatus, completedAt?: string) => limitWords({ status, expires_at: expires, completed_at: completedAt });

  it("names the 24-hour limit still ahead while a delivery is unfinished", () => {
    for (const status of ["queued", "leased", "retry_scheduled", "held"] as const) {
      expect(at(status)).toEqual({ term: "Gives up at", when: expires, note: "24 hours after it was created" });
    }
  });

  it("says when an exhausted delivery gave up, which may be before the 24 hours", () => {
    expect(at("exhausted", completed)).toEqual({ term: "Gave up at", when: completed });
    expect(at("exhausted")).toEqual({ term: "Gave up at", when: expires });
  });

  it("says when a delivered or stopped delivery finished, and never that it gave up", () => {
    for (const status of ["acknowledged", "quarantined"] as const) {
      expect(at(status, completed)).toEqual({ term: "Finished", when: completed });
      expect(at(status).when).toBeUndefined();
    }
  });
});
