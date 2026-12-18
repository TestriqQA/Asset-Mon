# User onboarding + forced first-login password reset — build plan

**Status:** plan, awaiting go-ahead. Nothing built.
**Date:** 2026-12-18
**Branch:** `deploy/aws-box` (or a new `feat/user-onboarding` off it — see "Branch" below)

---

## 1. Why

Today an admin creates a teammate at `Users → New user` and **types that person's
password themselves**. Three consequences, all measured in the code:

1. The admin knows that person's password permanently. Nothing ever forces a change.
2. No email is sent — `UsersService.create()` has no mail call at all. The admin has
   to pass the password on verbally or over WhatsApp.
3. **No tenant user can change their own password.** `changePassword` exists only for
   platform operators (`apps/api/src/platform/platform-auth.service.ts:550`).
   `PATCH /users/:id` accepts a password but is `@Roles('ADMIN')`, so an employee
   cannot reach it. The comment in `users.service.ts` claiming "Self-password changes
   are allowed for any user" is stale — the route makes it unreachable.

Separately, the workspace invite link hard-codes `role: 'EMPLOYEE'`
(`apps/api/src/auth/auth.service.ts:94`), so a manager can only be created through
`New user`. That path becomes usable once it stops requiring the admin to invent and
hand over a password.

## 2. What already exists and gets reused

Do not rebuild these:

| Need | Already in the repo |
|---|---|
| Short-lived, purpose-scoped, signed ticket | `MfaTicketService` — `apps/api/src/common/mfa/mfa-ticket.service.ts`. Own secret (`JWT_MFA_TICKET_SECRET`), HS256 pinned, purpose checked on verify. Add one purpose. |
| Login returning a non-token status + ticket | Already does it: `EMAIL_OTP_REQUIRED`, `TOTP_REQUIRED` |
| Login step machine in the UI | `apps/web/src/app/login/page.tsx:19` — `step: 'credentials' \| 'email' \| 'totp'` |
| Kill outstanding sessions | `User.tokenVersion`, enforced on access **and** on refresh |
| Password hashing | bcrypt cost 12 + rehash-on-login (`maybeRehash`) |
| Mail + delivery record | `MailerService` + `EmailLog` table (`sent` / `error` columns) |
| Three roles | `Role` enum `ADMIN \| ASSET_MANAGER \| EMPLOYEE`; `New user` dropdown already offers all three |
| Tamper-evident audit | hash-chained `AuditLog`; `user.create` already written |
| Brute-force defence | `failedLoginCount` + `lockedUntil` (423), throttler |

**Route guard comes free.** The web app saves a session only when full tokens arrive
(`saveSession` in `apps/web/src/lib/api.ts:7`). A `RESET_REQUIRED` response carries no
tokens, so nothing is stored and `api()` sends no bearer. A user in the forced-reset
state cannot reach `/dashboard` by typing the URL — there is nothing to authenticate
with. This satisfies spec item 5 without a client-side check.

## 3. Decisions

**D1 — The system generates the temp password, never the admin.**
10 chars from a `crypto.randomBytes` alphabet with look-alikes removed (no `0/O`,
`1/l/I`). The Password field is **removed** from the New-user dialog. This also
retires the "Password field is below the fold" bug found on 2026-12-17.

**D2 — The temp password is shown to the admin once, in the create response.**
Reason: Brevo mail can fail (and `EmailLog` records that it did), and with no fallback
the admin is stuck with an account nobody can sign in to. Shown once, with a copy
button and the line "temporary — expires in 24 hours, they must change it at first
sign-in". The blast radius is bounded by the expiry plus the forced change.
This is the one place this plan knowingly keeps "the admin can see it" — reversible
later by deleting one field from the response.

**D3 — The forced-reset gate fires AFTER MFA, never before.**
If the gate ran right after the password check, a stolen temp password alone would be
enough to set a new password — MFA bypassed entirely. Order is:
password → email OTP → authenticator → *then* `RESET_REQUIRED`.

**D4 — The reset ticket is bound to `tokenVersion` so it cannot be replayed.**
`MfaTicketService` tickets are stateless JWTs, valid until they expire. Setting the
password increments `tokenVersion`, so the ticket carries `tv` and the endpoint
rejects it when `user.tokenVersion !== claims.tv`. Effectively single-use.

**D5 — Admin-initiated resets set the flag too.**
`PATCH /users/:id` with a password (the existing `Users → Edit → New password`) sets
`mustChangePassword = true`. That is the path where the admin genuinely knows the
password, so it matters more there than at creation.

**D6 — Email is plain text; the "button" is a URL line.**
`MailerService.send()` passes only `text:` to nodemailer. Most clients auto-link a
bare URL. Adding an HTML body means changing a service every other mail shares —
out of scope here.

**D7 — New env var `APP_BASE_URL` for that link.**
The API has no public-URL variable today (the invite link is built client-side from
`window.location.origin`, `users/page.tsx:502`). **If unset, the email omits the link
entirely** rather than printing a broken `localhost` one.

**D8 — `POST /me/password` is in scope; "forgot password" is not.**
A forced-change flow with no way to change your password afterwards is half a feature.
Self-serve password reset by email needs its own token flow, rate limiting and
account-enumeration care — that is a separate piece of work.

**D9 — Existing users are untouched.** Both columns default to the "nothing pending"
state, so no current user sees a reset screen.

## 4. Schema

One migration, `packages/db/prisma/migrations/<ts>_add_temp_password_onboarding/`.
Two columns on `User`:

```prisma
mustChangePassword     Boolean   @default(false)
tempPasswordExpiresAt  DateTime?
```

```sql
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tempPasswordExpiresAt" TIMESTAMP(3);
```

`IF NOT EXISTS` deliberately — the squashed `20261024084205_init_postgres` lacks it and
that is already a recorded nit.

`passwordChangedAt` is **not** reused as the flag: `create()` already sets it to
`new Date()`, so it cannot mean "never changed".

## 5. Backend

### 5.1 `POST /users` (changed) — `apps/api/src/users/users.service.ts`
- `CreateUserDto` drops `password`.
- Generate the temp password; hash at `BCRYPT_COST`.
- Write `mustChangePassword: true`, `tempPasswordExpiresAt: now + 24h`.
- Send the mail through `events.emit('user.invited', …, { emails })` so it lands in
  `EmailLog` like every other mail.
- Audit `user.create` as today **plus** `tempPasswordIssued: true`. Never the password.
- Return the user **plus** `tempPassword` (D2).

### 5.2 `POST /users/:id/resend-temp-password` (new)
`@Roles('ADMIN')`. Without this an expired temp password is a dead end — the spec has
no answer for it. Generates a fresh password, resets the 24h clock, re-sends, audits
`user.tempPasswordReissued`. Refuses when `mustChangePassword` is already false.

### 5.3 Login gate — `apps/api/src/auth/auth.service.ts`
New private helper `finishLogin(tenant, user)`:

```
if (user.mustChangePassword) {
  if (tempPasswordExpiresAt && tempPasswordExpiresAt < now)
    throw Unauthorized({ code: 'TEMP_PASSWORD_EXPIRED' })   // "ask your admin to resend"
  return { code: 'RESET_REQUIRED',
           ticket: mfaTicket.sign('password_reset',
                                  { scope:'tenant', sub:user.id, tid:tenant.id, tv:user.tokenVersion },
                                  900) }
}
return this.issueTokens(...)
```

`issueTokens` has **six** call sites (lines 102, 165, 301, 391, 555, 607). The three
that are login completions get the gate: `login` (301), `loginMfaEmail` (555),
`loginMfaTotp` (607). `refresh` (391) gets it as defence in depth. `acceptInvite` (102)
and `signup` (165) do not — the person set their own password there. **Missing one site
leaves a bypass**, so §7 tests all six by name.

### 5.4 `POST /auth/set-new-password` (new)
Takes `{ ticket, newPassword, confirmPassword }`. Verifies purpose `password_reset`,
re-reads the user, checks `tv` (D4), validates the policy, refuses a password equal to
the current hash, then in one update: new hash, `mustChangePassword: false`,
`tempPasswordExpiresAt: null`, `passwordChangedAt: now`, `tokenVersion: { increment: 1 }`.
Audits `user.passwordSelfSet`. Returns full tokens.

### 5.5 `POST /me/password` (new) — `apps/api/src/me/me.controller.ts`
`{ currentPassword, newPassword }`, any signed-in role. Bumps `tokenVersion`, so other
sessions drop. Audits `user.passwordSelfChanged`.

### 5.6 Password policy (new shared helper)
There is no policy helper today — every DTO just says `@MinLength(8)`. New
`assertPasswordPolicy()`: at least 10 characters, not equal to the temp password, not
in a small obvious-password list. No character-class rules; they push people to
`Password1!` without adding real strength. Used by the two new endpoints only —
retrofitting signup/invite is a separate change.

## 6. Frontend

1. **`users/page.tsx`** — New-user dialog loses the Password field, gains a one-time
   "temporary password" panel with copy-to-clipboard after save, plus a mail-status
   line driven by whether the send succeeded. Row menu gains "Resend temp password".
   Invite card copy gains one line: managers are created here, not by the link.
2. **`login/page.tsx`** — `step` gains `'reset'`; handle `RESET_REQUIRED` exactly as
   `EMAIL_OTP_REQUIRED` is handled today, and render `TEMP_PASSWORD_EXPIRED` as a
   plain "ask your admin to send a new one".
3. **`/change-password`** — new page: new + confirm, live policy hints, on success save
   the returned session and go to `/dashboard`.
4. **`dashboard/settings/security/page.tsx`** — a "Change password" card calling
   `POST /me/password`. The page already does password step-ups, so the pattern exists.

## 7. Tests — all of these run before I call it done

Unit (jest, `npm -w @assetmon/api test`):
- temp-password generator: length, alphabet, no look-alikes, 1000 draws all distinct
- gate helper: flag off → tokens; flag on → `RESET_REQUIRED`; expired → `TEMP_PASSWORD_EXPIRED`
- `set-new-password`: ticket replay after a successful set → rejected (D4)
- policy helper: short, equal-to-temp, obvious → all rejected
- **all six `issueTokens` call sites** asserted individually (D3/§5.3)

End to end against local Docker, by running it:
- admin creates a manager → `EmailLog` row exists → login returns `RESET_REQUIRED`
  and **no** tokens → `/dashboard` unreachable → set password → dashboard loads as
  ASSET_MANAGER
- same with MFA on: order is password → OTP → `RESET_REQUIRED`, never earlier
- expiry: wind `tempPasswordExpiresAt` back, confirm the error, resend, confirm recovery
- admin resets someone's password → that person is forced to change on next login
- existing users unaffected (D9)
- `npm run verify`, `verify-tenant-isolation.sh`

## 8. Deploy notes

- `APP_BASE_URL=https://assetm.cinuteinfomedia.com` goes in **the box's `.env` only**.
  An earlier draft of this section said it also had to go in `docker-compose.prod.yml`;
  both halves of that were wrong. The box's compose file is `compose.yaml`, and the API
  service takes its whole environment from `env_file: .env`, so a new variable needs no
  compose change at all. The "compose fails to parse on a missing variable" trap is real
  but applies only to the `${NEXT_PUBLIC_*:?}` build args on the `web` service — adding
  `APP_BASE_URL` to compose would have *introduced* that hazard rather than avoided it.
- If `APP_BASE_URL` is missing the app still works; the onboarding email just omits the
  sign-in link instead of printing a broken one (`UsersService.sendTempPasswordMail`).
  So it is a quality-of-mail setting, not a boot requirement.
- Migration runs against RDS. Both statements are additive with defaults; no table
  rewrite risk at this size.
- Brevo is capped at 300 mails/day **shared with MFA codes**. Onboarding mail now draws
  from the same pool. Fine for a pilot; worth watching.

## 9. Deliberately not in scope

- Forgot password / self-serve reset by email (D8)
- Per-person invite links, and making the invite link role-aware
- Retrofitting the policy helper onto signup / invite / admin reset
- HTML email bodies (D6)
- Bulk invite

## 10. Checkpoints

Each ends with a commit, after your go-ahead, and nothing is pushed without you asking.

1. **Backend** — migration, create/resend, gate, `set-new-password`, `/me/password`,
   policy helper, all unit tests.
2. **Frontend** — users page, login `reset` step, `/change-password`, security card.
3. **Verification** — the §7 end-to-end run on local Docker, then the deploy steps in §8.

## 11. Branch

`deploy/aws-box` is 6 commits ahead of `main` and carries live production changes.
Recommend a `feat/user-onboarding` branch off it so an unfinished onboarding change can
never ride along with a hotfix deploy. Your call.
