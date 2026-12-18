import * as fs from 'fs';
import * as path from 'path';
import * as bcrypt from 'bcryptjs';
import { JwtService } from '@nestjs/jwt';
import { MfaTicketService, MFA_TICKET_PURPOSE } from '../common/mfa/mfa-ticket.service';
import { AuthService } from './auth.service';

/**
 * The forced first-login password change.
 *
 * Two kinds of test here, because the risk has two shapes:
 *
 *  1. STRUCTURAL — did every login path actually go through the gate? The gate can
 *     only be bypassed by *not calling it*, which no typechecker and no behavioural
 *     test would notice: a new login path that calls issueTokens directly simply
 *     works, and hands tokens to an account that owes a password change. This
 *     follows the same reasoning as route-guard-coverage.spec.ts.
 *
 *  2. BEHAVIOURAL — given the flag, does the gate do the right thing, and can the
 *     ticket it mints be replayed?
 */

// ───────────────────────────── structural ─────────────────────────────

const AUTH_SERVICE = path.resolve(__dirname, 'auth.service.ts');

/**
 * Methods allowed to call issueTokens directly, each with the reason it is not a
 * gated login completion. Anything else calling it is a bypass.
 */
const MAY_CALL_ISSUE_TOKENS: Record<string, string> = {
  finishLogin: 'the gate itself — this is where the check lives',
  setNewPassword: 'the user has just chosen their password; the obligation is discharged',
  signup: 'the workspace founder chose this password on the signup form seconds ago',
  acceptInvite: 'the invitee chose this password on the invite page seconds ago',
  issueTokens: 'the definition',
};

/** Login completions that MUST route through the gate. */
const MUST_GATE = ['login', 'refresh', 'loginMfaEmail', 'loginMfaTotp'];

/** Map every line of a class body to the method it sits in (2-space indent = method). */
function methodByLine(src: string): string[] {
  const lines = src.split('\n');
  const out: string[] = [];
  let current = '<top>';
  const DECL = /^ {2}(?:private |public |protected )?(?:async )?([A-Za-z_][A-Za-z0-9_]*)\s*\(/;
  for (const line of lines) {
    const m = DECL.exec(line);
    if (m) current = m[1];
    out.push(current);
  }
  return out;
}

describe('every token-issuing path is gated (structural)', () => {
  const src = fs.readFileSync(AUTH_SERVICE, 'utf8');
  const owner = methodByLine(src);
  const lines = src.split('\n');

  const callers = (needle: string) => {
    const found = new Set<string>();
    lines.forEach((line, i) => {
      if (line.includes('//') && line.indexOf('//') < line.indexOf(needle)) return; // commented out
      if (line.includes(`this.${needle}(`)) found.add(owner[i]);
    });
    return found;
  };

  it('no method calls issueTokens except the ones allowed to', () => {
    const unexpected = [...callers('issueTokens')].filter((m) => !(m in MAY_CALL_ISSUE_TOKENS));
    expect(unexpected).toEqual([]);
  });

  it.each(MUST_GATE)('%s completes through finishLogin', (method) => {
    expect([...callers('finishLogin')]).toContain(method);
  });

  it('none of the gated paths still calls issueTokens directly', () => {
    const direct = callers('issueTokens');
    for (const m of MUST_GATE) expect(direct.has(m)).toBe(false);
  });

  it('the gate reads the flag and the expiry', () => {
    // Cheap guard against the check being gutted while the call site survives.
    const body = src.slice(src.indexOf('private async finishLogin'));
    expect(body).toContain('mustChangePassword');
    expect(body).toContain('tempPasswordExpiresAt');
    expect(body).toContain('RESET_REQUIRED');
  });
});

// ──────────────────────────── behavioural ────────────────────────────

const TENANT = { id: 'tenant-1', slug: 'acme', status: 'ACTIVE' };

function makeService(dbOverrides: any = {}) {
  const mfaTicket = new MfaTicketService(new JwtService({}));
  const db: any = {
    tenant: { findUnique: jest.fn().mockResolvedValue(TENANT) },
    user: { findUnique: jest.fn(), update: jest.fn() },
    ...dbOverrides,
  };
  const svc = new AuthService(
    db as any,
    new JwtService({}) as any,
    {} as any,
    mfaTicket as any,
    { send: jest.fn().mockResolvedValue({ ok: true }) } as any,
  );
  return { svc, db, mfaTicket };
}

const baseUser = {
  id: 'user-1',
  tenantId: TENANT.id,
  email: 'dev@example.com',
  role: 'ASSET_MANAGER',
  active: true,
  tokenVersion: 3,
  mustChangePassword: false,
  tempPasswordExpiresAt: null as Date | null,
  passwordHash: '',
};

describe('finishLogin', () => {
  it('issues tokens when nothing is owed', async () => {
    const { svc } = makeService();
    const out: any = await (svc as any).finishLogin(TENANT, { ...baseUser });
    expect(out.accessToken).toBeTruthy();
    expect(out.refreshToken).toBeTruthy();
    expect(out.code).toBeUndefined();
  });

  it('withholds tokens and returns a ticket when a password change is owed', async () => {
    const { svc, mfaTicket } = makeService();
    const out: any = await (svc as any).finishLogin(TENANT, {
      ...baseUser,
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + 60_000),
    });
    expect(out.code).toBe('RESET_REQUIRED');
    expect(out.accessToken).toBeUndefined();
    expect(out.refreshToken).toBeUndefined();

    // The ticket must be spendable ONLY at the password-reset step.
    const claims = mfaTicket.verify(out.ticket, MFA_TICKET_PURPOSE.PASSWORD_RESET);
    expect(claims.sub).toBe(baseUser.id);
    expect(claims.tv).toBe(baseUser.tokenVersion);
    expect(() => mfaTicket.verify(out.ticket, MFA_TICKET_PURPOSE.PENDING)).toThrow();
    expect(() => mfaTicket.verify(out.ticket, MFA_TICKET_PURPOSE.STEP_UP)).toThrow();
  });

  it('refuses an expired temp password instead of letting them in', async () => {
    const { svc } = makeService();
    await expect(
      (svc as any).finishLogin(TENANT, {
        ...baseUser,
        mustChangePassword: true,
        tempPasswordExpiresAt: new Date(Date.now() - 1),
      }),
    ).rejects.toMatchObject({ response: { code: 'TEMP_PASSWORD_EXPIRED' } });
  });

  it('treats a missing expiry as "no deadline", not as expired', async () => {
    const { svc } = makeService();
    const out: any = await (svc as any).finishLogin(TENANT, { ...baseUser, mustChangePassword: true });
    expect(out.code).toBe('RESET_REQUIRED');
  });
});

describe('setNewPassword', () => {
  const TEMP = 'Tmp4xKqW9r';
  let tempHash: string;
  beforeAll(async () => {
    tempHash = await bcrypt.hash(TEMP, 4);
  });

  function pending(over: any = {}) {
    return { ...baseUser, mustChangePassword: true, passwordHash: tempHash, tempPasswordExpiresAt: new Date(Date.now() + 60_000), ...over };
  }

  function ticketFor(mfaTicket: MfaTicketService, user: any) {
    return mfaTicket.sign(
      MFA_TICKET_PURPOSE.PASSWORD_RESET,
      { scope: 'tenant', sub: user.id, tid: TENANT.id, tv: user.tokenVersion },
      900,
    );
  }

  it('sets the password, clears the obligation and signs the user in', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending();
    db.user.findUnique.mockResolvedValue(user);
    db.user.update.mockResolvedValue({ id: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion + 1 });

    const out: any = await svc.setNewPassword(ticketFor(mfaTicket, user), 'a fresh long password', 'a fresh long password');
    expect(out.accessToken).toBeTruthy();

    const data = db.user.update.mock.calls[0][0].data;
    expect(data.mustChangePassword).toBe(false);
    expect(data.tempPasswordExpiresAt).toBeNull();
    expect(data.tokenVersion).toEqual({ increment: 1 });
    expect(await bcrypt.compare('a fresh long password', data.passwordHash)).toBe(true);
  });

  it('rejects a replayed ticket once the password has been set', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending();
    const ticket = ticketFor(mfaTicket, user);
    // Second use: tokenVersion has moved on and the flag is down.
    db.user.findUnique.mockResolvedValue({ ...user, tokenVersion: user.tokenVersion + 1, mustChangePassword: false });
    await expect(svc.setNewPassword(ticket, 'another long password', 'another long password')).rejects.toMatchObject({
      response: { code: 'MFA_RESTART' },
    });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('refuses a ticket minted for a different flow', async () => {
    const { svc, db, mfaTicket } = makeService();
    db.user.findUnique.mockResolvedValue(pending());
    const wrong = mfaTicket.sign(MFA_TICKET_PURPOSE.STEP_UP, { scope: 'tenant', sub: baseUser.id, tid: TENANT.id, tv: 3 }, 900);
    await expect(svc.setNewPassword(wrong, 'another long password', 'another long password')).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('requires both fields to match', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending();
    db.user.findUnique.mockResolvedValue(user);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), 'a fresh long password', 'a fresh long passwore')).rejects.toThrow(
      /must match/,
    );
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('enforces the password policy', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending();
    db.user.findUnique.mockResolvedValue(user);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), 'short', 'short')).rejects.toThrow(/at least 10/);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), 'password123', 'password123')).rejects.toThrow(/too easy/);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('refuses to re-set the temporary password as the real one', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending();
    db.user.findUnique.mockResolvedValue(user);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), TEMP, TEMP)).rejects.toThrow(/different password/);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('refuses once the temp password has expired', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending({ tempPasswordExpiresAt: new Date(Date.now() - 1) });
    db.user.findUnique.mockResolvedValue(user);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), 'a fresh long password', 'a fresh long password')).rejects.toMatchObject(
      { response: { code: 'TEMP_PASSWORD_EXPIRED' } },
    );
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('refuses a deactivated user', async () => {
    const { svc, db, mfaTicket } = makeService();
    const user = pending({ active: false });
    db.user.findUnique.mockResolvedValue(user);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), 'a fresh long password', 'a fresh long password')).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('refuses a ticket pointing at another tenant', async () => {
    const { svc, db, mfaTicket } = makeService();
    // Ticket says tenant-1, but the user record belongs elsewhere.
    const user = pending({ tenantId: 'tenant-2' });
    db.user.findUnique.mockResolvedValue(user);
    await expect(svc.setNewPassword(ticketFor(mfaTicket, user), 'a fresh long password', 'a fresh long password')).rejects.toThrow();
    expect(db.user.update).not.toHaveBeenCalled();
  });
});
