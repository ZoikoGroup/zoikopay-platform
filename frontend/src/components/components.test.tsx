import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KpiCard } from "./KpiCard";
import { StatusBadge, toneOf } from "./StatusBadge";

describe("KpiCard", () => {
  it("shows a restricted card without any value", () => {
    render(<KpiCard period="7d" kpi={{ key: "volume", label: "Total payment volume", value: null, unit: "minor", previous: null, trend: [],
      restricted: true, restrictedReason: "Money amounts are not part of your role.", definition: "" }} />);
    expect(screen.getByText("Money amounts are not part of your role.")).toBeInTheDocument();
    expect(screen.queryByText(/£/)).toBeNull();
  });

  it("shows value, currency, comparison and data source", () => {
    render(<KpiCard period="7d" asOf={new Date().toISOString()} source="fixture" kpi={{ key: "volume", label: "Total payment volume", value: "1100000", currency: "GBP",
      unit: "minor", previous: "1000000", trend: [1, 2, 3], restricted: false, definition: "Sum of SUCCEEDED payments" }} />);
    expect(screen.getByText("£11,000.00")).toBeInTheDocument();
    expect(screen.getByText("GBP", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("+10.0%")).toBeInTheDocument();
    expect(screen.getByText("Mock data")).toBeInTheDocument();
  });
});

describe("StatusBadge", () => {
  it("pairs every status with a text label and a shape-based tone", () => {
    render(<StatusBadge status="REQUIRES_CUSTOMER_ACTION" />);
    expect(screen.getByText("Requires customer action")).toBeInTheDocument();
    expect(toneOf("SUCCEEDED")).toBe("positive");
    expect(toneOf("FAILED")).toBe("attention");
    expect(toneOf("PROCESSING")).toBe("pending"); // unknown outcome is not a failure (06-01)
    expect(toneOf("CANCELED")).toBe("ended");
  });
});
