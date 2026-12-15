import type { Request, Response } from "express";
import { parse } from "../middleware/http.js";
import type { Services } from "../services/context.js";
import { createSandbox, onboardingStatus, sandboxKeys, saveSetup, submitVerification } from "../services/onboarding.js";
import { sandboxToday } from "../services/sandboxToday.js";
import { errors } from "../types/errors.js";
import { sandboxRetryBody, setupBody, verificationBody } from "../validators/onboarding.js";
import { ctxOf, ok } from "./respond.js";

/** Instant TEST sandbox (retry), "Verify your email" status and "Verify your business" (OPEN_QUESTIONS Q42). */
export function onboardingController(s: Services) {
  const sessionUser = (req: Request) => {
    const user = req.session.user;
    if (!user) throw errors.unauthenticated();
    return user;
  };
  return {
    status: async (req: Request, res: Response) => ok(req, res, await onboardingStatus(s, ctxOf(req), sessionUser(req)), "console"),

    /** The sandbox's TEST publishable and secret key, once the email is verified (dashboard API keys card). */
    keys: async (req: Request, res: Response) => ok(req, res, await sandboxKeys(s, ctxOf(req), sessionUser(req)), "console"),

    /** "Today" on the sandbox dashboard: balance, gross volume today and yesterday, from the sandbox's own TEST records. */
    today: (req: Request, res: Response) => {
      sessionUser(req);
      ok(req, res, sandboxToday(s, ctxOf(req), req.query.tz), "console");
    },

    /** Create my sandbox / Try again: a self-registered person with no access and no sandbox. */
    createSandbox: async (req: Request, res: Response) => {
      const ctx = ctxOf(req);
      parse(sandboxRetryBody, req.body ?? {});
      const user = sessionUser(req);
      const sandbox = await createSandbox(s, ctx, user, "button");
      // The person's access just changed: issue a new session ID (no fixation across privilege changes).
      await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
      req.session.user = user;
      ok(req, res, { sandbox, next: "/" }, "console", undefined, 201);
    },

    /** Setup wizard after Register: one screen's answers, or `complete` (Q42 42.16). */
    saveSetup: (req: Request, res: Response) => {
      const ctx = ctxOf(req);
      sessionUser(req);
      const body = parse(setupBody, req.body);
      ok(req, res, { setup: saveSetup(s, ctx, body) }, "console");
    },

    submitVerification: async (req: Request, res: Response) => {
      const ctx = ctxOf(req);
      const body = parse(verificationBody, req.body);
      const verification = await submitVerification(s, ctx, sessionUser(req), body);
      ok(req, res, { verification }, "console", undefined, 201);
    },
  };
}
