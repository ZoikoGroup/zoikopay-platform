import type { ListSource } from './types.js';

export interface SourceDefinition {
    source: ListSource;
    publisher: string;
    /** Official download address. */
    url: string;
    /** Official page that documents the download (for reviewers, not fetched). */
    reference: string;
    /** The download may redirect only to these exact HTTPS hosts. */
    hosts: string[];
    maxBytes: number;
    /** A new file with fewer entries than this is refused and the active snapshot stays. */
    minEntries: number;
}

/**
 * Confirmed 2026-12-17 against the publishers' own pages and files (OPEN_QUESTIONS Q44):
 * - UK: gov.uk "The UK Sanctions List" links the FCDO XML; field meanings from gov.uk "Format guide for the UK Sanctions List".
 * - OFAC: Sanctions List Service exports (namespace notice 2024-05-07); they redirect to OFAC's published-file storage.
 * - UN: scsanctions.un.org consolidated XML (schema at scsanctions.un.org/sc-sanctions.xsd); it redirects to the UN file store.
 */
export const SOURCES: Record<ListSource, SourceDefinition> = {
    OFAC_SDN: {
        source: 'OFAC_SDN', publisher: 'US Treasury OFAC (SDN List)',
        url: 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML',
        reference: 'https://ofac.treasury.gov/sanctions-list-service',
        hosts: ['sanctionslistservice.ofac.treas.gov', 'wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com'],
        maxBytes: 100_000_000, minEntries: 10_000,
    },
    OFAC_CONS: {
        source: 'OFAC_CONS', publisher: 'US Treasury OFAC (Consolidated non-SDN List)',
        url: 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/CONSOLIDATED.XML',
        reference: 'https://ofac.treasury.gov/consolidated-sanctions-list-non-sdn-lists',
        hosts: ['sanctionslistservice.ofac.treas.gov', 'wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com'],
        maxBytes: 20_000_000, minEntries: 200,
    },
    UK: {
        source: 'UK', publisher: 'UK FCDO (UK Sanctions List)',
        url: 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml',
        reference: 'https://www.gov.uk/government/publications/the-uk-sanctions-list',
        hosts: ['sanctionslist.fcdo.gov.uk'],
        maxBytes: 100_000_000, minEntries: 3_000,
    },
    UN: {
        source: 'UN', publisher: 'UN Security Council (Consolidated List)',
        url: 'https://scsanctions.un.org/resources/xml/en/consolidated.xml',
        reference: 'https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list',
        hosts: ['scsanctions.un.org', 'unsolprodfiles.blob.core.windows.net'],
        maxBytes: 20_000_000, minEntries: 500,
    },
};

/** A refreshed list must keep at least this share of the previous snapshot's entries. */
export const MIN_SHARE_OF_PREVIOUS = 0.8;
/** Q44 decision 4: a list not confirmed current within 36 hours makes screening unavailable. */
export const FRESHNESS_MS = 36 * 3_600_000;
export const REFRESH_INTERVAL_MS = 12 * 3_600_000;
