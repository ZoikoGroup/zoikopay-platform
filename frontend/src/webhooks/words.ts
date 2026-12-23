import { formatDateTime } from "../services/format";
import type { Attempt, Delivery, EndpointStatus, SecretState } from "./api";

/**
 * Webhook states in words (docs/plans/webhooks.md §3). Each pairs a status
 * key that StatusBadge already knows (for its colour and glyph) with our label.
 * "Unknown is not failed": a delivery with no answer yet is neutral, never red.
 */
export interface Words { key: string; label: string }

export function endpointWords(status: EndpointStatus): Words {
  switch (status) {
    case "pending_verification": return { key: "PENDING", label: "Needs verification" };
    case "active": return { key: "ACTIVE", label: "Active" };
    case "disabled": return { key: "DISABLED", label: "Paused" };
    case "suspended": return { key: "SUSPENDED", label: "Suspended" };
    case "revoked": return { key: "REVOKED", label: "Deleted" };
  }
}

export function deliveryWords(d: Pick<Delivery, "status" | "last_outcome" | "next_attempt_at">): Words {
  switch (d.status) {
    case "acknowledged": return { key: "SUCCEEDED", label: "Delivered" };
    case "queued": case "leased": return { key: "PROCESSING", label: "Sending" };
    case "retry_scheduled":
      if (d.last_outcome === "no_answer") return { key: "UNKNOWN", label: "No answer yet" };
      return { key: "PENDING", label: d.next_attempt_at ? `Retrying (next at ${formatDateTime(d.next_attempt_at)})` : "Retrying" };
    case "quarantined": return { key: "REJECTED", label: "Rejected by endpoint" };
    case "exhausted": return { key: "EXPIRED", label: "Gave up" };
    case "held": return { key: "DISABLED", label: "Held" };
  }
}

/**
 * When a delivery stops trying, in the right tense: the limit still ahead
 * while it is unfinished, when it gave up, or when it finished. A delivery
 * gives up after its retries or 24 hours after it was created, whichever
 * comes first, so only the limit still ahead names the 24 hours.
 */
export function limitWords(d: Pick<Delivery, "status" | "expires_at" | "completed_at">): { term: string; when?: string; note?: string } {
  switch (d.status) {
    case "acknowledged": case "quarantined": return { term: "Finished", when: d.completed_at };
    case "exhausted": return { term: "Gave up at", when: d.completed_at ?? d.expires_at };
    default: return { term: "Gives up at", when: d.expires_at, note: "24 hours after it was created" };
  }
}

/** One attempt's result: the HTTP status, or "no answer" (a timeout is never a failure), and how we classified it. */
export function attemptWords(a: Attempt): string {
  switch (a.outcome) {
    case "acknowledged": return `${a.http_status ?? 200}: acknowledged`;
    case "retryable": return `${a.http_status ?? ""}: will retry`.trim();
    case "no_answer": return a.transport_error === "timeout" ? "No answer (timed out): will retry" : "No answer: will retry";
    case "redirect_refused": return `${a.http_status ?? ""}: redirect not followed, stopped`.trim();
    case "rejected": return `${a.http_status ?? ""}: rejected by endpoint, stopped`.trim();
    case "egress_blocked": return "Not sent: the address is not allowed";
  }
}

export function secretWords(state: SecretState): Words {
  switch (state) {
    case "active": return { key: "ACTIVE", label: "Signing" };
    case "next": return { key: "PENDING", label: "Next (waiting for confirmation)" };
    case "retired": return { key: "RETIRED", label: "Retired" };
    case "revoked": return { key: "REVOKED", label: "Revoked" };
  }
}

export const KIND_WORDS: Record<Delivery["kind"], string> = { event: "Event", test: "Test event", resend: "Resend" };
