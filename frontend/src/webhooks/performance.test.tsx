import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withSession } from "../test/fixtures";
import type { DeliverySummary } from "./api";
import { formatMs, SERIES, ticksFor } from "./Performance";
import { at, backend, context, endpoint, TYPES, user, type Call } from "./testkit";
import { WebhooksArea } from "./WebhooksArea";

/** The endpoint page's charts (Q45 45.L13): attempts by result, and response times of answers only. */
const WE = "we_" + "1".repeat(32);
const page = at(`/developers?view=webhook-endpoints&endpoint=${WE}`);
const HOUR = 3_600_000;
const start = Date.parse("2026-12-20T16:00:00Z");

function summary(over: Partial<DeliverySummary> = {}): DeliverySummary {
  const buckets = Array.from({ length: 24 }, (_, i) => ({ start: new Date(start + i * HOUR).toISOString(), delivered: 0, refused: 0, no_answer: 0 }));
  Object.assign(buckets[20] ?? {}, { delivered: 3, refused: 1 });
  Object.assign(buckets[23] ?? {}, { delivered: 2, no_answer: 2 });
  return { endpoint_id: WE, window: "24h", from: new Date(start).toISOString(), to: new Date(start + 24 * HOUR).toISOString(), simulated: true,
    delivered: 5, refused: 1, no_answer: 2, buckets, response_time_ms: { answered: 6, typical: 240, p95: 1180, slowest: 1460 }, timeout_ms: 15_000, ...over };
}
function stub(answer: unknown | ((c: Call) => unknown)) {
  return backend([
    [/GET \/api\/v1\/webhooks\/context/, context(true)],
    [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
    [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
    [/GET .*\/signing_secrets$/, { object: "list", data: [] }],
    [/GET .*\/deliveries/, { object: "list", data: [], has_more: false }],
    [/GET .*\/delivery_summary/, answer],
  ]);
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("endpoint charts", () => {
  it("keeps Delivered and Refused apart in a fixed order, and formats times plainly", () => {
    expect(SERIES.map((s) => s.label)).toEqual(["Delivered", "No answer yet", "Refused"]);
    expect(formatMs(240)).toBe("240 ms");
    expect(formatMs(1180)).toBe("1.2 s");
    expect(formatMs(15_000)).toBe("15 s");
    expect(ticksFor(4)).toEqual([0, 1, 2, 3, 4]);
    expect(ticksFor(37)).toEqual([0, 10, 20, 30, 40]);
    expect(ticksFor(0)).toEqual([0, 1]);
  });

  it("shows attempts by result with a legend, a keyboard readout and a table, and labels them simulated", async () => {
    const calls = stub(summary());
    render(withSession(<WebhooksArea />, user(["MDEV"]), page));
    const card = await screen.findByRole("region", { name: "Delivery attempts" });
    const legend = await within(card).findByRole("list", { name: "Legend" });
    expect([...legend.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Delivered 5", "No answer yet 2", "Refused 1"]);
    expect(card).toHaveTextContent("Simulated");
    expect(screen.getByText(/Simulated in TEST/)).toBeInTheDocument();

    const chart = within(card).getByRole("group", { name: /Delivery attempts per hour/ });
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    const readout = within(card).getByRole("status");
    expect(readout).toHaveTextContent("2Delivered");
    expect(readout).toHaveTextContent("2No answer yet");
    expect(readout).toHaveTextContent("0Refused");
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(within(card).getByRole("status")).toHaveTextContent("3Delivered");
    expect(within(card).getByRole("status")).toHaveTextContent("1Refused");
    fireEvent.keyDown(chart, { key: "Escape" });
    expect(within(card).queryByRole("status")).toBeNull();

    // The table lists only the hours with attempts.
    const table = within(card).getByRole("table", { name: "Delivery attempts per hour" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);

    fireEvent.click(screen.getByRole("radio", { name: "Last 7 days" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/delivery_summary?window=7d"))).toBe(true));
    expect(calls.find((c) => c.url.includes("delivery_summary"))?.url).toMatch(new RegExp(`/webhook_endpoints/${WE}/delivery_summary\\?window=24h$`));
  });

  it("gives the typical, 95% and slowest answer times against the timeout, and never times an attempt with no answer", async () => {
    stub(summary());
    render(withSession(<WebhooksArea />, user(["MDEV"]), page));
    const card = await screen.findByRole("region", { name: "Response time" });
    const figures = await within(card).findAllByRole("definition");
    expect(figures.map((f) => f.querySelector(".wh-figure-value")?.textContent)).toEqual(["240 ms", "1.2 s", "1.5 s"]);
    expect([...card.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["Typical", "95% faster than", "Slowest"]);
    expect(within(card).getByRole("img")).toHaveAccessibleName("Typical 240 ms, 95% faster than 1.2 s, slowest 1.5 s, out of a 15 s timeout.");
    expect(card).toHaveTextContent("Timeout · 15 s");
    expect(card).toHaveTextContent("2 attempts got no answer within 15 s: counted above as “No answer yet”, not timed here.");
    expect(card).toHaveTextContent("Of 6 attempts that got an answer.");
  });

  it("says so when there is nothing to show, and when Zoiko Pay's API has no summary yet", async () => {
    const empty = summary({ delivered: 0, refused: 0, no_answer: 0, response_time_ms: { answered: 0 } });
    empty.buckets = empty.buckets.map((b) => ({ ...b, delivered: 0, refused: 0, no_answer: 0 }));
    stub(empty);
    const { unmount } = render(withSession(<WebhooksArea />, user(["MDEV"]), page));
    expect(await screen.findByText(/No attempts in the last 24 hours/)).toBeInTheDocument();
    expect(screen.getByText("No answers to time yet.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/100%/);
    unmount();

    vi.unstubAllGlobals();
    stub([404, { code: "NOT_FOUND", title: "Not available yet", detail: "Delivery charts need a delivery summary from Zoiko Pay's webhook API (OPEN_QUESTIONS Q45 45.L13)." }]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), page));
    expect((await screen.findAllByText(/Delivery charts need a delivery summary/)).length).toBe(2);
  });
});
