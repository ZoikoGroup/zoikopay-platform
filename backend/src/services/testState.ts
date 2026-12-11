import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Logger } from "pino";
import type { ConsoleDataSource } from "../database/dataSource.js";
import type { ScreenStore, TestStateSnapshot } from "../screens/store.js";
import type { OnboardingStore } from "./onboarding.js";

/**
 * Keeps TEST console state (onboarded merchants, simulated payments, records
 * made or changed in the console) in a local JSON file, so a backend restart
 * does not lose it. Development only: config never sets the file in production.
 * Delete the file to start again from fresh fixtures.
 */
export function persistTestState(file: string, screens: ScreenStore, data: ConsoleDataSource, now: () => number, log: Logger, onboarding?: OnboardingStore): void {
  const path = resolve(file);
  try {
    const snap = JSON.parse(readFileSync(path, "utf8")) as TestStateSnapshot;
    screens.restore(snap, data);
    onboarding?.restore(snap.onboarding);
    log.info({ path, merchants: snap.merchants.length, payments: snap.payments.length }, "restored TEST state");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn({ err, path }, "could not read TEST state; starting from fixtures");
  }

  // Writes at most once per 300 ms; a temporary file and rename keep it whole.
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    timer = undefined;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, JSON.stringify({ ...screens.snapshot(now()), ...(onboarding ? { onboarding: onboarding.snapshot() } : {}) }));
      renameSync(`${path}.tmp`, path);
    } catch (err) {
      log.error({ err, path }, "could not save TEST state");
    }
  };
  screens.onChange = () => {
    timer ??= setTimeout(save, 300);
  };
  if (onboarding) onboarding.onChange = screens.onChange;
}
