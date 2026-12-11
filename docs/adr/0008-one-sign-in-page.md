# ADR 0008: One sign-in page for everyone, hosted by Zoiko iD

- Status: **PROPOSED**, needs CTO and Security approval. 01-02 §10.2 state: DRAFT. Security scope: yes. Financial scope: none.
- Date: 2026-12-10
- Author: to be named
- Accountable architecture owner: Global CTO; person to be named
- Mandatory concurrence: CISO / Security Engineering Lead (03-05 §19 G2, "identity protocol"); person to be named
- Amends: [ADR 0003](0003-admin-console-bff.md) (the console's own sign-in form and the OAuth password grant)
- Builds on: ADR 0007 (provider-agnostic token verification)
- Specs: 02-02 §2.4 (authentication and sessions), 02-02 ZP-PER-WF-001 (identity and session screen), 03-05 §7.1 and §7.2
- Related: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md) Q41 (decisions and open items), Q36 36.5 and 36.10, Q38, Q39

## Context

The console had its own sign-in form. The backend checked the password with
Keycloak through the OAuth password grant, and a second Keycloak client
(`zoikopay-console-admin`, a service account) created accounts and set
passwords. Four single sign-on buttons sat beside the form but no provider was
connected. ADR 0003 already noted that OAuth 2.1 discourages the password
grant because the application sees the password.

The task (2026-12-10): one sign-in page for merchants and Zoiko staff, in
a clean layout with Zoiko Pay's own name, logo and colours; email then
password, "Remember me", "Forgot your password?", clear errors, show/hide
password; create account with a strength meter and email verification; a new
account gets no access (Q36 36.5, 36.10); Keycloak stays, the code stays
provider-agnostic; WCAG 2.2 AA, mobile, no tokens or passwords in logs or the
browser.

## Options considered

| # | Option | For | Against | Outcome |
|---|---|---|---|---|
| 0 | Keep the console's own form (status quo) | No change | The console handles every password; the password grant is deprecated (OAuth 2.1) and cannot do MFA, brokered SSO, email verification or password reset without more privileged service-account code in the console | Rejected |
| 1 | **Zoiko iD's own page: a Keycloak login theme, authorization code + PKCE** | The console never sees a password; MFA, brokered SSO, verify email, reset password and brute-force protection come from the identity provider; one Keycloak client; standard OIDC only | The theme is FreeMarker inside Keycloak, a second place for UI code; a full-page redirect | **Chosen** (developer's choice, 2026-12-10) |
| 2 | Console pages that call Keycloak's APIs (password grant, admin API) | One codebase for UI | Keeps the password in the console and needs an admin service account with user-write rights, the larger attack surface | Rejected |

## Decision

1. **One page.** Everyone signs in on Zoiko iD's page. Locally that is the
   Keycloak realm `zoikopay` with the theme in
   `deploy/compose/keycloak/themes/zoikopay` (mounted read-only). The page
   used never decides access; grants from merchant.memberships do (Q39).
2. **One client.** `zoikopay-console`: confidential, standard flow only, PKCE
   S256, exact redirect URI `…/auth/callback`, password grant and implicit
   flow off. `zoikopay-console-admin` and its service account are removed.
3. **Console routes** (BFF, `backend/src/controllers/authController.ts`):
   same-origin form POSTs to `/auth/signin`, `/auth/register`
   (`prompt=create`), `/auth/reauth` (`prompt=login`, `max_age=0`, own
   `login_hint`) and `/auth/password` (`kc_action=UPDATE_PASSWORD`), and
   `GET /auth/callback`. State, nonce and verifier stay in the server-side
   session; attempts are single use and expire after 5 minutes; tokens never
   reach the browser. No route accepts a password.
4. **Provider-agnostic.** Only standard OIDC parameters, except Keycloak's
   `kc_action` for the password page, which another issuer would replace with
   its own account page link.
5. **Step-up** re-authenticates on Zoiko iD's page. The callback must carry the
   same subject and an `auth_time` from after the step-up started; then
   sensitive actions are allowed for 5 minutes, as before.
6. **Email** for verification and reset goes to Mailpit in the local stack
   (SMTP inside the compose network only).

## Consequences

- The console no longer processes passwords; Keycloak's brute-force
  protection, email verification and reset apply to every account.
- Single sign-on buttons appear on the page as soon as a provider is
  connected in Keycloak, with no console change.
- The theme is UI code outside the React app. `backend/test/realm.test.ts`,
  `frontend/src/test/loginTheme.test.ts` and `frontend/src/test/brand.test.ts`
  check its files, script, labels and palette; `make e2e-auth` uses it for real.
- A production Zoiko iD must provide an equivalent branded page, or host this
  theme; that is an open item (Q41).

## Amendment (2026-12-10): old look, setup wizard and TEST sandbox

- **Look.** The theme now uses the console sign-in design from main before
  this ADR (commit 7d73486): navy campaign panel with the office photo, hero,
  four features and a payment evidence card on the left; a white card with
  "Log in | Register" tabs on the right. Email and password are on one screen
  again. The flow is unchanged: one client, one page, create account, email
  verification. There is no Change password tab (that stays in console
  Settings, through Keycloak).
- **After sign-up.** A verified person with no access sees a setup wizard and
  can create one instant TEST sandbox, becoming its owner. This is an
  exception to Q36, Q40 and Q41 41.10, recorded as Q42 (pending lead review).

## Amendment (2026-12-10, second): sandbox at Register, verify email from the dashboard

Pending lead review; details in Q42 42.9 to 42.14.

- **Register** asks for email, full name, country (ISO 3166-1 list) and
  password. Email verification is no longer required before the first sign-in
  (realm `verifyEmail` is off). The person comes straight back to the console,
  which asks the gateway for their TEST sandbox at once. People who sign in
  rather than register keep "You don't have access yet". (Changed again on
  2026-12-11, Q42 42.16: a setup wizard opens over the new TEST dashboard and
  only saves answers; the sandbox already exists. The email pages get a
  compact layout with a top bar.)
- **Verify your email** and **Change your email** are Keycloak
  application-initiated actions (`kc_action=VERIFY_EMAIL`, `UPDATE_EMAIL`) on
  the same theme, started from the console with a same-origin POST like
  Change password. The console trusts only the `email_verified` claim in a
  verified ID token (at the callback, or from a token refresh).
- **Verify your business** stays locked until the email is verified.
- **Email** goes to Mailpit unless the developer sets `ZP_SMTP_*` in the
  git-ignored `deploy/compose/.env` (for example Gmail with an App Password).
  The realm file holds only `${ZP_KC_SMTP_*}` placeholders; the password
  is never committed. `make e2e-auth` clears these settings and uses Mailpit.
