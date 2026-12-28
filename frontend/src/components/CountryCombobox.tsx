import { useId, useMemo, useRef, useState } from 'react';

export type CountryOption = { code: string; label: string };

/** Common short names people type that are not part of the official country name. */
const ALIASES: Record<string, string[]> = {
    US: ['usa', 'america', 'united states of america'],
    GB: ['uk', 'britain', 'great britain', 'england', 'scotland', 'wales'],
    AE: ['uae'],
    KR: ['korea'],
    RU: ['russia'],
};

export function countryFlag(code: string) {
    return String.fromCodePoint(...Array.from(code).map(ch => 127397 + ch.charCodeAt(0)));
}

/** Every country when the text is empty; otherwise matches on name, code or short name, best matches first. */
export function filterCountries(countries: CountryOption[], query: string) {
    const q = query.trim().toLowerCase();
    if (!q) return countries;
    const score = (c: CountryOption) => {
        const name = c.label.toLowerCase();
        const aliases = ALIASES[c.code] ?? [];
        if (c.code.toLowerCase() === q || aliases.includes(q) || name === q) return 0;
        if (name.startsWith(q) || aliases.some(a => a.startsWith(q))) return 1;
        return name.includes(q) ? 2 : 3;
    };
    return countries
        .map(c => ({ c, s: score(c) }))
        .filter(x => x.s < 3)
        .sort((a, b) => a.s - b.s || a.c.label.localeCompare(b.c.label))
        .map(x => x.c);
}

/** A country field you can type into or open as a list (ARIA combobox pattern). */
export function CountryCombobox({ label, value, countries, onChange }: { label: string; value: string; countries: CountryOption[]; onChange: (code: string) => void }) {
    const id = useId();
    const listId = id + '-list';
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const listRef = useRef<HTMLUListElement>(null);
    const current = countries.find(c => c.code === value);
    const matches = useMemo(() => filterCountries(countries, query), [countries, query]);

    function show() { setQuery(''); setActive(Math.max(0, countries.findIndex(c => c.code === value))); setOpen(true); }
    function close() { setOpen(false); setQuery(''); }
    function pick(code: string) { close(); onChange(code); }
    function move(to: number) {
        const next = Math.min(Math.max(to, 0), matches.length - 1);
        setActive(next);
        listRef.current?.children[next]?.scrollIntoView?.({ block: 'nearest' });
    }

    return <div className="field country-combobox">
        <label htmlFor={id}>{label}</label>
        <div className="country-combobox-control">
            <input
                id={id}
                className="input"
                role="combobox"
                aria-expanded={open}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={open && matches[active] ? `${listId}-${matches[active].code}` : undefined}
                autoComplete="off"
                placeholder="Type or choose a country, e.g. USA or UK"
                value={open ? query : current ? `${countryFlag(current.code)} ${current.label}` : ''}
                onFocus={show}
                onClick={() => { if (!open) show(); }}
                onBlur={close}
                onChange={e => { setQuery(e.target.value); setActive(0); setOpen(true); }}
                onKeyDown={e => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else move(active + 1); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); move(active - 1); }
                    else if (e.key === 'Enter') { if (open && matches[active]) { e.preventDefault(); pick(matches[active].code); } }
                    else if (e.key === 'Escape') { close(); }
                }}
            />
            <span className="country-combobox-chevron" aria-hidden="true">▾</span>
        </div>
        {open && <ul id={listId} ref={listRef} role="listbox" aria-label={label} className="country-combobox-list">
            {matches.length
                ? matches.map((c, i) => <li
                    key={c.code}
                    id={`${listId}-${c.code}`}
                    role="option"
                    aria-selected={c.code === value}
                    className={i === active ? 'active' : undefined}
                    onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(c.code)}
                >{countryFlag(c.code)} {c.label}</li>)
                : <li className="country-combobox-empty" aria-disabled="true">No country matches “{query.trim()}”.</li>}
        </ul>}
    </div>;
}
