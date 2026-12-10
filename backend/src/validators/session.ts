import { z } from "zod";

export const environmentBody = z.object({ environment: z.enum(["TEST", "LIVE"]) }).strict();

export const overviewQuery = z.object({
  period: z.enum(["24h", "7d", "30d"]).default("7d"),
  currency: z.string().regex(/^[A-Z]{3}$/).default("GBP"),
  merchantId: z.string().regex(/^mer_[a-z0-9_]{1,60}$/).optional(),
});
