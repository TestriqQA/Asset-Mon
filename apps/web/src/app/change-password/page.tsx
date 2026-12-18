'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api, setSession, getResetTicket, clearResetTicket } from '@/lib/api';
import { Field, inputClass, Button } from '@/components/ui';
import { ArrowRight, KeyRound, ShieldCheck, Check, X } from 'lucide-react';

/**
 * Forced password change: the last step of signing in when an admin created the
 * account, or reset its password.
 *
 * There is no route guard to write here. The server issues no tokens with a
 * RESET_REQUIRED response, so nothing is stored in localStorage and the dashboard
 * is simply unreachable — typing /dashboard into the address bar gets a bounce
 * back to /login from the api() helper, which has no bearer to send. The only way
 * onto this page is the ticket in sessionStorage, which only /login puts there.
 */

const MIN_LENGTH = 10;

export default function ChangePasswordPage() {
  const r = useRouter();
  const [ticket, setTicket] = useState<string | null>(null);
  const [form, setForm] = useState({ newPassword: '', confirmPassword: '' });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const t = getResetTicket();
    if (!t) {
      // Landed here directly, or the tab was reopened. Nothing to spend.
      toast.message('Sign in to continue.');
      r.replace('/login');
      return;
    }
    setTicket(t);
  }, [r]);

  const longEnough = form.newPassword.length >= MIN_LENGTH;
  const matches = form.confirmPassword.length > 0 && form.newPassword === form.confirmPassword;
  const canSubmit = longEnough && matches && !loading;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket || !canSubmit) return;
    setLoading(true);
    try {
      const s = await api<any>('/auth/set-new-password', {
        method: 'POST',
        body: JSON.stringify({ ticket, newPassword: form.newPassword, confirmPassword: form.confirmPassword }),
        auth: false,
      });
      clearResetTicket();
      if (!s?.accessToken) {
        // Should not happen: a successful set returns a full session.
        toast.message('Password set — please sign in.');
        r.replace('/login');
        return;
      }
      setSession(s);
      toast.success('Password set. Welcome to AssetMon.');
      r.push('/dashboard');
    } catch (err: any) {
      const code = err?.payload?.code || err?.payload?.message?.code;
      if (code === 'TEMP_PASSWORD_EXPIRED') {
        clearResetTicket();
        toast.error('That temporary password has expired. Ask your workspace admin to send a new one.');
        r.replace('/login');
      } else if (code === 'MFA_RESTART') {
        // Ticket spent, tampered with, or timed out.
        clearResetTicket();
        toast.message('That took too long — please sign in again.');
        r.replace('/login');
      } else {
        // Policy rejections land here, and the server's wording is the useful part
        // ("too easy to guess", "different from the temporary one").
        toast.error(err?.message || 'Could not set that password.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (!ticket) return null;

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200">
          <KeyRound className="h-5 w-5" />
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-ink-900">Choose your password</h1>
        <p className="mt-1 text-sm text-ink-500">
          You signed in with a temporary password. Pick your own to finish — only you will know it.
        </p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="New password">
            <input
              className={inputClass}
              type="password"
              autoComplete="new-password"
              autoFocus
              required
              value={form.newPassword}
              onChange={(e) => setForm({ ...form, newPassword: e.target.value })}
            />
          </Field>
          <Field label="Confirm new password">
            <input
              className={inputClass}
              type="password"
              autoComplete="new-password"
              required
              value={form.confirmPassword}
              onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
            />
          </Field>

          {/* Live, so nobody submits and gets told off for something they could see. */}
          <ul className="space-y-1 text-xs">
            <Rule ok={longEnough} text={`At least ${MIN_LENGTH} characters`} />
            <Rule ok={matches} text="Both entries match" />
          </ul>

          <Button type="submit" loading={loading} size="lg" className="w-full" disabled={!canSubmit}>
            Set password & continue <ArrowRight className="h-4 w-4" />
          </Button>
        </form>

        <p className="mt-6 flex items-start gap-2 text-xs text-ink-500">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
          Your temporary password stops working as soon as this is saved, and anyone signed
          in as you elsewhere is signed out.
        </p>

        {/* Without this the page is a dead end: there is no nav here and no session
            to sign out of, so the only way back would be editing the address bar. */}
        <button
          type="button"
          onClick={() => { clearResetTicket(); r.replace('/login'); }}
          className="mt-4 text-xs text-ink-500 hover:text-ink-700 hover:underline"
        >
          Sign in as someone else
        </button>
      </div>
    </main>
  );
}

function Rule({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className={'flex items-center gap-1.5 ' + (ok ? 'text-emerald-700' : 'text-ink-400')}>
      {ok ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
      {text}
    </li>
  );
}
