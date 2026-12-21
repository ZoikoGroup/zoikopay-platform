import { Search } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { EventType } from "./api";

/** A sample of an event's JSON, as Zoiko Pay would send it (the 04-06 minimal payload; Q45 45.10: no aggregate version). */
export function sampleEvent(t: Pick<EventType, "name" | "object_type" | "schema_version">): string {
  const idPrefix = t.object_type === "payment_intent" ? "pi" : t.object_type.slice(0, 3) || "obj";
  return JSON.stringify({
    id: "evt_0123456789abcdef0123456789abcdef", type: t.name, schema_version: t.schema_version, api_version: "2026-12-19",
    occurred_at: "2026-12-19T09:30:00Z", environment: "test", data: { object: t.object_type || "object", id: `${idPrefix}_fedcba9876543210fedcba9876543210` },
  }, null, 2);
}

export function groupsOf(types: EventType[]): [string, EventType[]][] {
  const out = new Map<string, EventType[]>();
  for (const t of types) out.set(t.group, [...(out.get(t.group) ?? []), t]);
  return [...out];
}

/**
 * The searchable event catalogue, grouped by object. Each event says what it
 * means and what it does not; events not available yet are greyed out with the
 * reason. Choosing a group picks today's available events only, among those
 * shown: a new event type is never added to an endpoint silently. A group's box
 * is half-ticked when some of its shown events are chosen, and each group says
 * how many of its available events are chosen. "Show chosen only" narrows the
 * list to what the endpoint gets (handy when editing one).
 */
export function EventPicker({ types, selected, onChange }: { types: EventType[]; selected: string[]; onChange: (next: string[]) => void }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [chosenOnly, setChosenOnly] = useState(false);
  const [focus, setFocus] = useState<string | undefined>(selected[0] ?? types.find((t) => t.available)?.name);
  const q = query.trim().toLowerCase();
  const has = (name: string) => selected.includes(name);
  const shown = useMemo(() => types.filter((t) => (!q || t.name.includes(q) || t.meaning.toLowerCase().includes(q) || t.group.toLowerCase().includes(q))
    && (!chosenOnly || selected.includes(t.name))), [types, q, chosenOnly, selected]);
  const groupTotals = useMemo(() => new Map(groupsOf(types).map(([g, list]) => [g, list.filter((t) => t.available).map((t) => t.name)])), [types]);
  const toggle = (name: string, on: boolean) => {
    onChange(on ? [...selected.filter((n) => n !== name), name] : selected.filter((n) => n !== name));
    if (on) setFocus(name);
  };
  const focused = types.find((t) => t.name === focus);

  return (
    <div className="wh-picker">
      <div className="wh-picker-list">
        <label className="field">
          <span className="label">Search events</span>
          <span className="wh-search"><Search size={14} aria-hidden="true" />
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="payment_intent, capture, unknown…" />
          </span>
        </label>
        <div className="row wh-count-row">
          <p className="subtle wh-count" aria-live="polite">{selected.length === 0 ? "No events chosen: only test events will be sent." : `${selected.length} chosen`}</p>
          <label className="row wh-toggle">
            <input type="checkbox" checked={chosenOnly} disabled={!selected.length && !chosenOnly} onChange={(e) => setChosenOnly(e.target.checked)} /> Show chosen only
          </label>
        </div>
        {groupsOf(shown).map(([group, list]) => {
          const available = list.filter((t) => t.available).map((t) => t.name);
          const chosen = available.filter(has).length;
          const all = available.length > 0 && chosen === available.length;
          const inGroup = groupTotals.get(group) ?? [];
          const chosenInGroup = inGroup.filter(has).length;
          return (
            <fieldset key={group} className="wh-group">
              <legend>
                <label className="row">
                  <input type="checkbox" checked={all} disabled={!available.length}
                    ref={(el) => { if (el) el.indeterminate = chosen > 0 && !all; }}
                    onChange={(e) => onChange(e.target.checked ? [...new Set([...selected, ...available])] : selected.filter((n) => !available.includes(n)))} />
                  <span>{group}</span>
                </label>
                <span className="subtle wh-group-count">{inGroup.length ? `${chosenInGroup} of ${inGroup.length} chosen` : "none available yet"}</span>
              </legend>
              {list.map((t) => (
                <div key={t.name} className="wh-event" data-available={t.available} onMouseEnter={() => setFocus(t.name)}>
                  <label className="row">
                    <input type="checkbox" checked={has(t.name)} disabled={!t.available} onChange={(e) => toggle(t.name, e.target.checked)}
                      onFocus={() => setFocus(t.name)} aria-describedby={`${id}-${t.name}`} />
                    <span className="mono">{t.name}</span>
                  </label>
                  <p id={`${id}-${t.name}`} className="subtle">
                    {t.available ? <>{t.meaning} <em>Not:</em> {t.not_meaning}</> : <>Not available yet. {t.unavailable_reason}</>}
                  </p>
                </div>
              ))}
            </fieldset>
          );
        })}
        {!shown.length && <p className="muted">{q ? <>No event matches “{query}”{chosenOnly && " among the chosen ones"}.</> : "No events chosen yet."}</p>}
      </div>
      <aside className="wh-sample" aria-label="Sample payload">
        <div className="eyebrow">Sample payload</div>
        {focused ? <>
          <div className="mono wh-sample-name">{focused.name}</div>
          {focused.available ? <pre className="mono">{sampleEvent(focused)}</pre> : <p className="subtle">{focused.unavailable_reason}</p>}
          <p className="subtle">Only the object and its ID are sent. Fetch the details from the API.</p>
        </> : <p className="subtle">Choose an event to see what it looks like.</p>}
      </aside>
    </div>
  );
}
