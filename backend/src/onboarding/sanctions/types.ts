/**
 * Self-hosted sanctions screening (OPEN_QUESTIONS Q44). TEST only.
 * Lists come from the official publishers; nothing about an applicant leaves this machine.
 */
export const LIST_SOURCES = ['OFAC_SDN', 'OFAC_CONS', 'UK', 'UN'] as const;
export type ListSource = typeof LIST_SOURCES[number];

export type EntryKind = 'INDIVIDUAL' | 'ENTITY' | 'VESSEL' | 'AIRCRAFT';

/** A date of birth as a list states it: often partial, approximate or a range. */
export type DobFact =
    | { kind: 'DATE'; year: number; month: number; day: number }
    | { kind: 'MONTH'; year: number; month: number }
    | { kind: 'YEAR'; year: number; approximate: boolean }
    | { kind: 'RANGE'; from: number; to: number };

export interface ListName {
    /** The name as published, in Latin script. */
    full: string;
    type: 'PRIMARY' | 'VARIATION' | 'ALIAS';
    /** OFAC "weak" a.k.a. or UN/UK "low quality" alias. */
    weak: boolean;
}

export interface ListEntry {
    source: ListSource;
    /** The publisher's stable identifier (OFAC uid, UK Unique ID, UN reference number). */
    uid: string;
    kind: EntryKind;
    names: ListName[];
    dobs: DobFact[];
    programs: string[];
}

export interface ParsedList {
    source: ListSource;
    entries: ListEntry[];
    /** Publication date as the file states it, for the record only (freshness uses our own checks). */
    published?: string;
}
