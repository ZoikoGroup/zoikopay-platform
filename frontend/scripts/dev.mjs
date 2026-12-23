// Frontend-local startup. It starts the backend only when it is not already healthy.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontend = fileURLToPath(new URL("../", import.meta.url));
const backend = fileURLToPath(new URL("../../backend/", import.meta.url));
const npmCli = process.env.npm_execpath;
if (!npmCli) {
  console.error("Start the console through npm.");
  process.exit(1);
}

async function healthy(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(750) });
    return response.ok;
  } catch {
    return false;
  }
}

// Written by backend/scripts/start-onboarding-local.mjs while a local backend is starting or running.
const backendInstanceFile = path.join(backend, ".data", "dev-backend.pid");

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

function runningBackendStarter() {
  try {
    const pid = Number(readFileSync(backendInstanceFile, "utf8").trim());
    return Number.isInteger(pid) && pid > 1 && processAlive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

const BACKEND_HEALTH = "http://localhost:4000/api/v1/health/live";
// Startup is slow (minutes) on a memory-starved machine right after a reboot, so wait for as long as a backend
// process is alive; the cap only stops a backend that is alive but never answers.
const MAX_BACKEND_WAIT_MS = 10 * 60_000;

let backendChild;
let backendExited = false;
if (!(await healthy(BACKEND_HEALTH))) {
  const external = runningBackendStarter();
  if (external) {
    console.log(`Zoiko Pay backend is already starting in another terminal (pid ${external}); waiting for it.`);
  } else {
    backendChild = spawn(process.execPath, [npmCli, "run", "dev"], {
      cwd: backend,
      env: process.env,
      stdio: "inherit",
    });
    backendChild.on("exit", () => {
      backendExited = true;
    });
  }
  const started = Date.now();
  let lastReport = started;
  while (Date.now() - started < MAX_BACKEND_WAIT_MS) {
    if (await healthy(BACKEND_HEALTH)) break;
    // Our own starter may exit at once because another terminal claimed the backend first; then follow that one.
    if (backendExited && !runningBackendStarter()) break;
    if (!backendChild && !runningBackendStarter()) break;
    if (Date.now() - lastReport >= 15_000) {
      lastReport = Date.now();
      console.log(`Waiting for Zoiko Pay backend on http://localhost:4000 (${Math.round((lastReport - started) / 1000)}s)...`);
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!(await healthy(BACKEND_HEALTH))) {
    console.error("Backend did not become ready on http://localhost:4000.");
    if (backendChild && backendChild.exitCode === null) backendChild.kill("SIGTERM");
    process.exit(1);
  }
  // A backend owned by another terminal is left alone when this launcher stops.
  if (backendExited) backendChild = undefined;
}

const frontendReady = await healthy("http://localhost:5173/");
if (frontendReady) {
  console.log("Zoiko Pay frontend is already running at http://localhost:5173/");
  if (backendChild?.exitCode === null) backendChild.kill("SIGTERM");
  process.exit(0);
}

const frontendChild = spawn(process.execPath, [npmCli, "run", "dev:direct"], {
  cwd: frontend,
  env: process.env,
  stdio: "inherit",
});

let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  if (frontendChild.exitCode === null) frontendChild.kill("SIGTERM");
  if (backendChild?.exitCode === null) backendChild.kill("SIGTERM");
  setTimeout(() => process.exit(code), 1500).unref();
};
frontendChild.on("exit", code => stop(code ?? 0));
backendChild?.on("exit", code => {
  if (!stopping) stop(code ?? 1);
});
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
