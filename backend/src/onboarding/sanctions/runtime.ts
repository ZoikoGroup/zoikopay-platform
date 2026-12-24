/**
 * Self-hosted sanctions screening for TEST onboarding (Q44). Off unless
 * ONBOARDING_SANCTIONS_SCREENING=enabled, and never built in production (app.ts).
 */
import type { Repository } from '../repository.js';
import type { Governance } from '../verificationGate.js';
import { SanctionsScreener, ZoikoSanctionsAdapter } from './adapter.js';
import { ScreeningDispatcher, sumsubSanctionsConflict, type Logger } from './dispatcher.js';
import { SanctionsLists } from './lists.js';
import { PgScreeningRecords } from './records.js';
import { PgScreeningStore } from './store.js';
import { Rescreener } from './rescreen.js';

export const SWEEP_INTERVAL_MS = 60_000;

export interface SanctionsRuntimeOptions {
    databaseUrl: string;
    repo: Repository;
    /** TEST tenants to sweep (Q44 44.17). */
    tenants: () => string[] | Promise<string[]>;
    sumsubConfigFile?: string;
    log: Logger;
    /** Restrictions and EDD levels (verificationGate); screening never runs where verification is blocked. */
    governance?: Governance;
}

export class SanctionsRuntime {
    readonly store: PgScreeningStore;
    readonly records: PgScreeningRecords;
    readonly lists: SanctionsLists;
    readonly screener: SanctionsScreener;
    readonly adapter: ZoikoSanctionsAdapter;
    readonly dispatcher: ScreeningDispatcher;
    readonly rescreener: Rescreener;
    private timer?: ReturnType<typeof setInterval>;

    constructor(private options: SanctionsRuntimeOptions) {
        this.store = new PgScreeningStore(options.databaseUrl);
        this.records = new PgScreeningRecords(this.store);
        this.lists = new SanctionsLists(this.store);
        this.screener = new SanctionsScreener(this.lists, this.records);
        this.adapter = new ZoikoSanctionsAdapter(this.screener);
        this.dispatcher = new ScreeningDispatcher(options.repo, this.adapter, this.lists, this.records, options.tenants, Date.now, options.log, options.governance);
        this.rescreener = new Rescreener(options.repo, this.screener, this.lists, this.store, options.tenants, Date.now, options.log);
    }

    private tick = () => {
        void this.dispatcher.sweep().catch((e: unknown) => this.options.log.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'sanctions screening sweep failed'));
        if (!this.dispatcher.refused) void this.rescreener.catchUp();
    };

    /** Checks the provider guard, loads and refreshes the lists, then sweeps every minute and rescreens after each list change. */
    async start() {
        if (this.timer) return;
        this.timer = setInterval(this.tick, SWEEP_INTERVAL_MS);
        this.timer.unref();
        const conflict = await sumsubSanctionsConflict(this.options.sumsubConfigFile);
        if (conflict) {
            this.dispatcher.refuse(conflict);
            this.options.log.warn({}, 'sanctions screening refused: ' + conflict);
        }
        this.lists.onChange(changes => {
            this.tick();
            if (!this.dispatcher.refused) void this.rescreener.onListChange(changes);
        });
        await this.lists.start();
        this.tick();
    }

    async stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        this.lists.stop();
        await this.store.close();
    }
}
