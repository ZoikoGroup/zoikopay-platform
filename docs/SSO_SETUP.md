# Console sign-in and single sign-on

Everyone (merchants and Zoiko staff) signs in on one page: Zoiko iD's own
sign-in page, which locally is the Keycloak realm `zoikopay` with the Zoiko Pay
login theme (`deploy/compose/keycloak/themes/zoikopay`). The console only starts
the sign-in and finishes it. What a person sees afterwards depends only on their
grants (merchant.memberships, OPEN_QUESTIONS Q39), never on the page or button
they used. See ADR 0008 and OPEN_QUESTIONS Q41.

## Current local status

- One Keycloak client, `zoikopay-console` (confidential, authorization code + PKCE S256, no password grant). The account-admin service client is gone.
- Create account, verify email and forgot password are Keycloak pages in the same theme. Their email goes to Mailpit at http://localhost:8025; nothing leaves the machine.
- No Microsoft, Google, Apple or company identity provider is connected, so the sign-in page shows no single sign-on buttons (Q41: hidden until connected).
- A new account, whether created on the page or brokered from a provider, has no grant and sees "You don't have access yet" until an owner invites the person or a role request is approved (Q36 36.5, 36.10).

## Start locally

```sh
make up      # Keycloak (with the theme mounted read-only) and Mailpit
```

Keycloak keeps no data volume in the local stack, so `make up` after a realm or
compose change recreates it and imports `deploy/compose/keycloak/zoikopay-realm.json`
again. Then start the console (`zoiko-pay-console/README.md`) and open
http://localhost:5173.

## Connect Microsoft, Google or a company directory

1. In the Keycloak Admin Console, realm `zoikopay`, add the identity provider (OIDC, SAML, Google, Microsoft) with a stable alias.
2. Register Keycloak's broker callback URI (shown on that page) with the external provider. Keep the client secret in Keycloak or a secret store, never in this repository or the console's `.env`.
3. Keep verified account linking: never link an existing privileged user only because an email string matches.
4. The button appears on the Zoiko Pay sign-in page by itself (the theme lists `social.providers`). Nothing changes in the console: no flag, no alias, no restart.

Keycloak documents the [Google setup](https://www.keycloak.org/docs/latest/server_admin/#_google) and [Microsoft setup](https://www.keycloak.org/docs/latest/server_admin/#_microsoft).

Apple needs its own developer registration, an HTTPS return URL (not `localhost`) and a reviewed Keycloak adapter; none exists yet. See [Apple's instructions](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/).

## Flow and protections

1. The browser submits a same-origin form POST to `/auth/signin` (or `/auth/register`, `/auth/reauth`, `/auth/password`). Other origins get 403; GET gets 404.
2. The backend creates state, nonce and a PKCE verifier and keeps them in the server-side session. The redirect URI and request options are fixed on the server; nothing in the request can change them.
3. Zoiko iD shows its page and checks the password (brute-force protection on, email never enumerated).
4. `/auth/callback` needs the same session, a matching state and an attempt no older than five minutes. The attempt is consumed before the code is exchanged, so a replay fails.
5. `openid-client` exchanges the code and verifies PKCE, issuer, audience, nonce and the ID token. Anything invalid creates no session.
6. Sign-in regenerates the session ID and reads grants from the gateway; if they cannot be read, no session is created and the Zoiko iD session is ended.
7. Step-up sends `prompt=login`, `max_age=0` and the user's own `login_hint`; the callback requires the same subject and a fresh `auth_time`. Password change uses Keycloak's `kc_action=UPDATE_PASSWORD`.
8. Tokens stay in the server-side session. Callback codes, state and Location headers are kept out of request logs.

## Verification

Backend tests (`backend/test/signIn.test.ts`, `stepUp.test.ts`, `realm.test.ts`) cover the routes, state binding, expiry, replay, cancellation, failed verification, membership failure, safe return paths, the realm settings and the theme files. Frontend tests cover the console pages and the theme's script. `make e2e-auth` signs in through the real themed page, creates an account, verifies it through Mailpit, changes and resets the password, and checks step-up. Brokered providers are not tested end to end until one is connected.
