import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScreenView } from "../components/ScreenView";
import { screenExists, STEPS } from "../hooks/useSetupGuide";
import { DeveloperBar } from "../layouts/ShellExtras";
import { NAV } from "../navigation/navConfig";
import { Sidebar } from "../navigation/Sidebar";
import { AreaPage } from "../pages/AreaPage";
import { api } from "../services/api";
import { me, withSession } from "../test/fixtures";
import type { RecordView, ScreenList } from "../types/api";

/**
 * One Webhooks screen in the console (OPEN_QUESTIONS Q45): the side rail, the
 * Developers bar, the dashboard tip and the Setup guide open
 * /developers?view=webhook-…, the old address redirects there, and the
 * Developer Hub no longer shows or adds its old webhook endpoint records.
 */
afterEach(() => { vi.restoreAllMocks(); });
const DEV = me(["overview.view", "area.developers"], { personas: ["MOWN"] });

describe("links to Developers → Webhooks", () => {
  it("the side rail opens the new endpoints page", () => {
    render(withSession(<Sidebar collapsed={false} onToggle={() => undefined} onNavigate={() => undefined} />, DEV));
    expect(screen.getByRole("link", { name: "Webhooks" })).toHaveAttribute("href", "/developers?view=webhook-endpoints");
  });

  it("the Developers bar opens the new endpoints page and events log", () => {
    render(withSession(<DeveloperBar />, DEV, "/developers"));
    fireEvent.click(screen.getByRole("button", { name: /Developers/ }));
    expect(screen.getByRole("link", { name: "Webhooks" })).toHaveAttribute("href", "/developers?view=webhook-endpoints");
    expect(screen.getByRole("link", { name: "Events" })).toHaveAttribute("href", "/developers?view=webhook-events");
  });

  it("the Setup guide step opens the add panel on the new page", () => {
    const step = STEPS.find((s) => s.key === "webhook");
    expect(step).toMatchObject({ to: "/developers?view=webhook-endpoints&add=1", permission: "area.developers" });
    expect(screenExists(step?.to ?? "")).toBe(true);
  });
});

describe("the old webhook address", () => {
  it("redirects to the new page and keeps the merchant", async () => {
    const item = NAV.find((n) => n.key === "developers");
    if (!item) throw new Error("no Developers item");
    let at = "";
    function Where() { const l = useLocation(); at = `${l.pathname}${l.search}`; return null; }
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 })));
    render(withSession(<Routes><Route path="/developers" element={<><AreaPage item={item} /><Where /></>} /></Routes>, DEV,
      "/developers?view=webhooks&merchant=mer_0123"));
    await waitFor(() => expect(at).toBe("/developers?view=webhook-endpoints&merchant=mer_0123"));
    vi.unstubAllGlobals();
  });
});

describe("the Developer Hub (ZP-BRW-013)", () => {
  const row = (id: string, kind: string, value: string): RecordView => ({
    id, status: "ACTIVE", version: 1, environment: "TEST", isOwnRequest: false, updatedAt: "2026-12-21T09:00:00Z", actions: [],
    fields: { kind, merchant: "Northwind UK", name: kind, value, expires: "—" },
  });
  const list: ScreenList = {
    screen: { id: "ZP-BRW-013", title: "Merchant Developer Hub & Reporting" },
    summary: [{ label: "Active keys", value: "1" }, { label: "Webhooks failing", value: "1" }, { label: "Reports", value: "0" }],
    statuses: ["ACTIVE"], total: 2,
    create: { label: "Add webhook endpoint", allowed: true, fields: [] } as unknown as ScreenList["create"],
    items: [row("key_1", "API key", "sk_test_••••7311"), row("whe_1", "Webhook endpoint", "https://hooks.example/zoiko")],
  };

  it("hides the old webhook endpoints and their add button, and links to Webhooks", async () => {
    vi.spyOn(api, "screen").mockResolvedValue({ data: list, meta: { requestId: "t", environment: "TEST", source: "fixture", asOf: "2026-12-21T09:00:00Z" } });
    render(withSession(<ScreenView screenId="ZP-BRW-013" />, DEV, "/developers?screen=ZP-BRW-013&create=1&record=whe_1"));
    expect(await screen.findByText("key_1")).toBeInTheDocument();
    expect(screen.queryByText("whe_1")).toBeNull();
    expect(screen.queryByText(/hooks\.example/)).toBeNull();
    expect(screen.queryByText("Webhooks failing")).toBeNull();
    expect(screen.getByText("Active keys")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add webhook endpoint/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull(); // neither the old create form nor the old record opens
    expect(screen.getByRole("link", { name: /Open Webhooks/ })).toHaveAttribute("href", "/developers?view=webhook-endpoints");
  });
});
