import { z } from "zod";

/**
 * Instant TEST sandbox retry and "Verify your business" (OPEN_QUESTIONS Q42).
 * TEST data only: no identity document, national ID or full bank details is
 * accepted, and text that looks like a token is refused.
 */
/** Control characters other than tab, newline and carriage return. */
const hasControlCharacter = (v: string) => [...v].some((ch) => {
  const c = ch.charCodeAt(0);
  return (c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127;
});
const plain = (max: number, min = 1) => z.string().trim().min(min).max(max)
  .refine((v) => !hasControlCharacter(v), "plain text only")
  .refine((v) => !v.includes("eyJ"), "plain text only");
const country = z.string().regex(/^[A-Z]{2}$/, "use a two-letter country code such as GB");
const email = z.string().trim().max(254).regex(/^[^\s@]{1,64}@[^\s@]{1,120}\.[a-z]{2,24}$/i, "enter a valid email address");
const phone = z.string().trim().regex(/^\+?[0-9 ()-]{6,24}$/, "enter a phone number, for example +44 20 7946 0000");

/** Create my sandbox / Try again: the name and country come from the account, not the request. */
export const sandboxRetryBody = z.strictObject({});

/**
 * Setup wizard after Register (Q42 42.16): one screen's answers at a time, or
 * `complete` when the person finishes or skips the last screen. The answers
 * only shape the console (business name in the bar, the Setup guide's order);
 * the sandbox keeps the name it was created with.
 */
export const SETUP_NEEDS = ["online_payments", "payment_links", "invoicing", "recurring_billing"] as const;
const website = z.string().trim().max(200)
  .regex(/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,24}(:[0-9]{2,5})?(\/[^\s]*)?$/i, "enter a website such as example.com");
export const setupBody = z.strictObject({
  businessName: plain(200).optional(),
  country: country.optional(),
  website: z.union([z.literal(""), website]).optional(),
  description: plain(500).optional(),
  needs: z.array(z.enum(SETUP_NEEDS)).max(SETUP_NEEDS.length).refine((v) => new Set(v).size === v.length, "choose each need once").optional(),
  otherNeed: z.union([z.literal(""), plain(200)]).optional(),
  setupPath: z.enum(["guided", "developer"]).optional(),
  complete: z.literal(true).optional(),
}).refine((v) => Object.keys(v).length > 0, "send at least one answer");

export const BUSINESS_TYPES = ["sole_trader", "company", "partnership", "non_profit"] as const;
export const INDUSTRIES = ["Software", "Retail", "Food and drink", "Professional services", "Education", "Health and fitness",
  "Travel and hospitality", "Non-profit", "Other"] as const;

/** Adults only: 18 to 120 years old on the console's clock. */
const dateOfBirth = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD").refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return false;
  const now = new Date();
  const adult = new Date(Date.UTC(now.getUTCFullYear() - 18, now.getUTCMonth(), now.getUTCDate()));
  const oldest = new Date(Date.UTC(now.getUTCFullYear() - 120, now.getUTCMonth(), now.getUTCDate()));
  return d <= adult && d >= oldest;
}, "the representative must be at least 18");

export const verificationBody = z.strictObject({
  business: z.strictObject({
    type: z.enum(BUSINESS_TYPES),
    legalName: plain(200),
    registrationNumber: z.string().trim().regex(/^[A-Za-z0-9 -]{1,40}$/, "letters, digits, spaces and hyphens only"),
    industry: z.enum(INDUSTRIES),
    addressLine1: plain(200),
    city: plain(100),
    postcode: z.string().trim().regex(/^[A-Za-z0-9 -]{2,12}$/, "enter a postcode"),
    country,
    productDescription: plain(500, 10),
  }),
  representative: z.strictObject({
    firstName: plain(100),
    lastName: plain(100),
    email,
    phone,
    dateOfBirth,
    title: plain(80),
    isOwner: z.boolean(),
  }),
  publicDetails: z.strictObject({
    statementDescriptor: z.string().trim().regex(/^(?=.*[A-Za-z])[A-Za-z0-9 .&'-]{5,22}$/, "5 to 22 letters, digits or spaces"),
    supportEmail: email,
    supportPhone: z.union([z.literal(""), phone]).optional(),
  }),
  payout: z.strictObject({
    accountHolderName: plain(200),
    accountNumber: z.string().trim().regex(/^[A-Za-z0-9 ]{6,40}$/, "enter an account number or IBAN")
      .refine((v) => v.replace(/ /g, "").length >= 6 && v.replace(/ /g, "").length <= 34, "6 to 34 characters"),
    routingCode: z.union([z.literal(""), z.string().trim().regex(/^[0-9 -]{4,11}$/, "enter a sort code or routing number")]).optional(),
  }),
  confirmTestData: z.literal(true, "confirm that every value is TEST data"),
  confirmAccurate: z.literal(true, "confirm the details"),
});
