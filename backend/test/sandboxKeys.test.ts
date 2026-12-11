import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { registerTestMerchant } from "../src/database/fixtures.js";
import { makeTestApp } from "./helpers.js";

describe("TEST keys of a sandbox made at Register (dashboard API keys card)", () => {
  it("creates a publishable and a secret key once, and the secret works with the TEST API", async () => {
    const t = makeTestApp();
    const merchant = registerTestMerchant({ id: "mer_sbx_keys_test_1", tenantId: "ten_sbx_keys_test_1", legalEntityId: "cell_uk_01",
      displayName: "Keys Test sandbox", currencies: ["GBP"], environment: "TEST" });
    const at = new Date().toISOString();

    const first = t.services.screens.sandboxKeys(merchant, at);
    expect(first.publishable).toMatch(/^pk_test_[A-Za-z0-9]{24}$/);
    expect(first.secret).toMatch(/^sk_test_[A-Za-z0-9]{24}$/);
    expect(first.secretMasked).toBe(`sk_test_••••${first.secret!.slice(-4)}`);
    // Asking again returns the same keys, not new ones.
    expect(t.services.screens.sandboxKeys(merchant, at)).toEqual(first);
    // The secret itself is never stored on the record.
    expect(JSON.stringify(t.services.screens.rawRows("ZP-STR-034"))).not.toContain(first.secret);

    const made = await request(t.app).post("/v1/payment_intents").set("Authorization", `Bearer ${first.secret}`).send({ amount_minor: 1200 });
    expect(made.status).toBe(201);
    expect(made.body.merchant).toBe(merchant.id);
  });

  it("keeps the sandbox, its setup answers and its keys across a backend restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zp-sbx-"));
    try {
      const testStateFile = join(dir, "state.json");
      const first = makeTestApp({ config: { testStateFile } });
      const sandbox = { tenantId: "ten_sbx_restart_1", merchantId: "mer_sbx_restart_1", environment: "TEST" as const, businessName: "Restart sandbox",
        products: [], createdAt: new Date().toISOString(), grantExpiresAt: new Date(Date.now() + 86_400_000).toISOString() };
      first.services.onboarding.rememberSandbox("sub-restart", sandbox);
      first.services.onboarding.rememberSetup("sub-restart", { status: "complete", businessName: "Restart sandbox", needs: [] } as never);
      const merchant = registerTestMerchant({ id: sandbox.merchantId, tenantId: sandbox.tenantId, legalEntityId: "cell_uk_01",
        displayName: sandbox.businessName, currencies: ["GBP"], environment: "TEST" });
      const keys = first.services.screens.sandboxKeys(merchant, new Date().toISOString());
      await new Promise((r) => setTimeout(r, 500)); // the save is debounced

      const again = makeTestApp({ config: { testStateFile } });
      expect(again.services.onboarding.sandboxFor("sub-restart")).toEqual(sandbox);
      expect(again.services.onboarding.setupFor("sub-restart")).toMatchObject({ status: "complete" });
      expect(again.services.screens.sandboxKeys(merchant, new Date().toISOString())).toEqual(keys);
      expect((await request(again.app).get("/v1/payment_intents").set("Authorization", `Bearer ${keys.secret!}`)).status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is not served without a session", async () => {
    const t = makeTestApp();
    expect((await request(t.app).get("/api/v1/onboarding/keys")).status).toBe(401);
  });
});
