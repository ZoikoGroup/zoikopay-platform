import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toneOf } from "../components/StatusBadge";
import { sentTo } from "./EventsLog";
import { deliveryWords, endpointWords, secretWords } from "./words";

/** Developers → Webhooks keeps the approved Zoiko Pay palette (frontend/src/test/brand.test.ts) and readable status words. */
const css = readFileSync(join(__dirname, "webhooks.css"), "utf8");
const tokens = readFileSync(join(__dirname, "../styles/tokens.css"), "utf8");
const components = readFileSync(join(__dirname, "../styles/components.css"), "utf8");

function hexOf(name: string): string {
  const v = tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
  if (!v) throw new Error(`missing token --${name}`);
  return v;
}
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return (r ?? 0) * 0.2126 + (g ?? 0) * 0.7152 + (b ?? 0) * 0.0722;
}
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

describe("webhooks palette", () => {
  it("uses design tokens only: no colour literals, no unknown variables", () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(body).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(body).not.toMatch(/\b(rgba?|hsla?|oklch|color-mix)\(/i);
    expect(body).not.toMatch(/:\s*(red|green|blue|black|white|gray|grey|orange|yellow)\b/i);
    const used = [...new Set([...body.matchAll(/var\(--([a-z0-9-]+)\)/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(tokens, `--${name}`).toMatch(new RegExp(`--${name}:`));
  });

  it("keeps every status tone readable on cards and on the page (WCAG 2.2 AA)", () => {
    for (const tone of ["positive", "attention", "pending", "ended"]) {
      const rule = components.match(new RegExp(`\\.status\\[data-tone="${tone}"\\][^{]*\\{[^}]*color:\\s*var\\(--([a-z0-9-]+)\\)`))?.[1];
      expect(rule, tone).toBeDefined();
      for (const bg of ["surface-1", "surface-2", "bg"]) expect(contrast(hexOf(rule ?? ""), hexOf(bg)), `${tone} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    // Links and the selected tab use the brand green on white.
    expect(contrast(hexOf("brand"), hexOf("surface-1"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("webhook status words", () => {
  it("never shows an unknown or missing answer as a failure", () => {
    expect(toneOf(deliveryWords({ status: "retry_scheduled", last_outcome: "no_answer" }).key)).toBe("neutral");
    expect(toneOf(sentTo(0).key)).toBe("neutral");
    expect(sentTo(0).label).toBe("No endpoint listens");
    expect([sentTo(1).label, sentTo(3).label]).toEqual(["Sent to 1 endpoint", "Sent to 3 endpoints"]);
  });

  it("gives each state its own tone", () => {
    const tone = (w: { key: string }) => toneOf(w.key);
    expect(tone(deliveryWords({ status: "acknowledged" }))).toBe("positive");
    expect(tone(deliveryWords({ status: "quarantined" }))).toBe("attention");
    expect(tone(deliveryWords({ status: "exhausted" }))).toBe("ended");
    expect(tone(deliveryWords({ status: "held" }))).toBe("ended");
    expect(tone(deliveryWords({ status: "retry_scheduled", last_outcome: "retryable" }))).toBe("pending");
    expect(tone(endpointWords("active"))).toBe("positive");
    expect(tone(endpointWords("suspended"))).toBe("attention");
    expect(tone(endpointWords("pending_verification"))).toBe("pending");
    expect(tone(secretWords("revoked"))).toBe("ended");
  });
});
