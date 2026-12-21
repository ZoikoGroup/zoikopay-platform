import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { EventPicker } from "./EventPicker";
import { TYPES } from "./testkit";

/** The event picker on its own: half-ticked groups, "x of y chosen", and "Show chosen only". */
function Picker({ initial = [] as string[] }) {
  const [selected, setSelected] = useState(initial);
  return <EventPicker types={TYPES} selected={selected} onChange={setSelected} />;
}
const group = (name: RegExp) => screen.getByRole("group", { name });
const box = (g: HTMLElement) => within(g).getAllByRole("checkbox")[0] as HTMLInputElement;

describe("event picker", () => {
  it("half-ticks a group when some of its events are chosen and counts them", () => {
    render(<Picker />);
    const provider = group(/Provider result/);
    expect(provider).toHaveTextContent("0 of 2 chosen");
    expect(group(/Intent/)).toHaveTextContent("0 of 1 chosen");
    expect(screen.getByRole("checkbox", { name: "Show chosen only" })).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "payment_intent.authorization_confirmed" }));
    expect(provider).toHaveTextContent("1 of 2 chosen");
    expect(box(provider)).toBePartiallyChecked();
    expect(box(provider)).not.toBeChecked();

    // Ticking the half-ticked group picks the rest of today's available events, never the unavailable one.
    fireEvent.click(box(provider));
    expect(provider).toHaveTextContent("2 of 2 chosen");
    expect(box(provider)).toBeChecked();
    expect(box(provider)).not.toBePartiallyChecked();
    expect(screen.getByRole("checkbox", { name: "payment_intent.failed" })).not.toBeChecked();
    expect(screen.getByText("2 chosen")).toBeInTheDocument();
  });

  it("shows only the chosen events when asked, and says when the search finds none of them", () => {
    render(<Picker initial={["payment_intent.outcome_unknown"]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Show chosen only" }));
    expect(screen.queryByRole("group", { name: /Intent/ })).toBeNull();
    expect(screen.queryByText("payment_intent.failed")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "payment_intent.authorization_confirmed" })).toBeNull();
    const provider = group(/Provider result/);
    expect(within(provider).getByRole("checkbox", { name: "payment_intent.outcome_unknown" })).toBeChecked();
    // The count is for the whole group, not only what is shown.
    expect(provider).toHaveTextContent("1 of 2 chosen");

    fireEvent.change(screen.getByLabelText("Search events"), { target: { value: "created" } });
    expect(screen.getByText("No event matches “created” among the chosen ones.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search events"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "payment_intent.outcome_unknown" }));
    expect(screen.getByText("No events chosen yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show chosen only" }));
    expect(group(/Intent/)).toBeInTheDocument();
  });
});
