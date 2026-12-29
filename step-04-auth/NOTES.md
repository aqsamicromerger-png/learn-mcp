# Step 04 notes: Auth

Live server: https://learn-mcp-step-04.aqsa-mcp-27.workers.dev/mcp

Route: FDE Hackathon

Hours: total 5

Defence video: https://youtu.be/xc-JidxM13E

## What I built and how to run it

Maine Cloudflare Workers par Better Auth ke saath secure authentication system banaya, jisme sign-up, sign-in, OAuth authorization, company selection aur MCP tools ki protection shamil hai. Forgot Password / Password Recovery feature bhi implement karwaya.

To run it in PowerShell, inside this folder:

```powershell
npm.cmd install
npm.cmd run setup
npm.cmd run migrate:local
npm.cmd run dev
npm.cmd test
npx.cmd cf deploy
```

A deploy needs two secrets on the Worker, `BETTER_AUTH_SECRET` and `RESEND_API_KEY`. Their values are never in this repo.

## My decisions

- **Email and password sign-in.** I picked this from the options Claude offered.
- **Forgot password.** The step doesn't ask for it. I added it, with emails sent through Resend.
- **A password reset signs the user out everywhere.** I chose this, so someone who stole a password loses access too.

**What I changed:** Maine Forgot Password feature add karne ko kaha.

## How one company's data stays apart

- The company comes from the verified token. The user chose it when they connected. No tool takes a company or user ID as input.
- Every request looks up the user's role in the `member` table, so removing or demoting someone works on their next request.
- Each note's KV key is `org:<company>:user:<user>:note:<id>`, so a user can only reach their own notes in that company.
- `test/isolation.test.ts` proves it: one user can't read, list or delete another user's note, and one person's notes in two companies stay apart.

## Security review

Claude reviewed token validation, redirect URIs, secret handling and CORS on 2026-12-29. 89 tests pass.

**Fixed:**

1. The database now holds only a hash of a password reset token, so a copy of the database can't be used to take over an account.
2. `list_notes` checks that every note KV returns belongs to the caller, whatever cursor it was given.
3. Our fetcher for Client ID Metadata Documents refuses a URL with a username or password in it.

**Already right, and now tested:** the fetcher refuses redirects (301, 302, 303, 307 and 308) and lets 304 Not Modified through. An app can only use the return address it registered. Another website can't sign in or call `/mcp` from a user's browser.

**Known limits:**

- Sign-up doesn't check that the email address is yours. That needs a domain of my own at Resend, and must be done before a real client uses this.
- For the same reason, reset emails only reach the address of my own Resend account.
- After a password reset, an app's old access token can still work for up to 10 minutes.

## Company sign-in (SSO)

Added with Better Auth's `@better-auth/sso` plugin (OpenID Connect). 114 tests pass, 25 of them for this, against a pretend company service. It has not been tried with a real Okta or Entra ID account.

**How it fits with the connector's OAuth sign-in.** They are two separate sign-ins, one inside the other:

1. Claude or ChatGPT sends the user to our sign-in page. This is the connector's OAuth sign-in, and here **our server** is the one that gives out tokens.
2. The user chooses "Sign in with your company" and goes to their company's service. This is SSO, and here our server is only a client that asks "who is this?".
3. The user comes back, allows the app, and the app gets **our** token, made for our `/mcp` address. The company's own token never reaches the app, and we don't store it.

**Our own rules still decide what someone may do:**

- Staff always start as `member`. A role that the company's service sends is ignored.
- `/mcp` still looks up the role in our `member` table on every request. Someone our admin removed can't come back by signing in again.
- A company must prove its email domain in DNS first, and can only sign in people of that domain.
- A password account is never handed to a company, and nobody can sign up with a password on a company's domain.

**To set it up:** an admin opens `/company-sign-in`, fills in the issuer, domain, client ID and client secret, and adds the DNS record that the page shows. SAML is switched off, because OpenID Connect covers Okta and Entra ID.

**Known limits:** the company's client secret is stored in D1 as plain text. When a company closes someone's account, new sign-ins stop, but an app that is already connected keeps working until our admin removes that person.

## Enterprise-Managed Authorization and ID-JAG

**How it differs from SSO.** SSO only answers "who is this?", and each employee still connects the app and allows it. With Enterprise-Managed Authorization, the company's identity provider also decides **which employees may use this server**. The app gets a signed note from it, an ID-JAG, and swaps the note for our token. There is no sign-in page and no consent page, and when the company removes someone, no new notes are given out.

|                          | SSO                                 | Enterprise-Managed Authorization             |
| ------------------------ | ----------------------------------- | -------------------------------------------- |
| Who decides on access    | The user allows it, our rules apply | The company's admin, then our rules apply    |
| What the user sees       | Our page, the company's, consent    | Nothing                                      |
| What our server receives | An ID token, made for our server    | An ID-JAG, made for our server, from the app |

**What our auth server would need to accept an ID-JAG:**

1. Accept the `urn:ietf:params:oauth:grant-type:jwt-bearer` grant at the token endpoint, and announce it in our metadata, together with the `urn:ietf:params:oauth:grant-profile:id-jag` profile.
2. Check the ID-JAG:
   - **Type:** `typ` is `oauth-id-jag+jwt`.
   - **Keys:** the signature matches the keys that the identity provider publishes.
   - **Issuer:** `iss` is a provider that this company registered with us, never just any valid one.
   - **Audience:** `aud` is our auth server's own issuer address.
   - **Expiry:** `exp` has not passed. Each `jti` should be accepted only once.
   - **App:** `client_id` is the app that is asking.
3. Find the user by issuer and `sub`, only inside that company. For an account that existed before, match the email once, on a domain the company has proved, and then remember the `sub`.
4. Check that the user is a member of the company, with the role from our own table.
5. Give out our own short token, made for the `resource` in the ID-JAG (our `/mcp`), with `org_id`, and without a refresh token.

**Does Better Auth support it yet? No.** Checked on 2026-12-29: `@better-auth/oauth-provider` and `@better-auth/mcp` have no such grant, in 1.7.32 or in 1.8.0-beta.13, so it was not built. A package from another author, `better-auth-id-jag` (0.9.0), says it adds this. It is not from the Better Auth team, so I would review it before trusting it with sign-in.

Sources: [MCP docs](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization), [Claude's guide](https://claude.com/docs/connectors/building/enterprise-managed-auth), [the ID-JAG draft](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/).

## What each client shows

Checked on 2026-12-29 with my own account.

- **Claude:** I signed in, saved a note and listed my company's members, with my role shown as Admin (`claude-sign-in.png`, `claude.png`).
- **ChatGPT:** with the same account, it found the note I saved from Claude and listed the members (`chatgpt.png`).
- **Password reset:** the real email arrived.
- **Claude Desktop:** not checked.

My email address is covered in the screenshots, because this repo is public.

## Practice

Practice: not done yet

## Reflection

- What I learned: Maine Better Auth, OAuth, JWT, Cloudflare D1, KV, authentication security aur API secrets ko securely manage karna seekha.
- What was hard, and how I got past it: Authentication aur password recovery ka flow samajhna mushkil tha. Maine code ko step-by-step review kiya, errors samjhe aur Claude aur ChatGPT ki guidance se issues solve kiye.
- What I will learn next on my own: Main MCP authentication, OAuth security, token management aur AI agents ke saath secure integration ko independently implement karna seekhna chahti hoon.
