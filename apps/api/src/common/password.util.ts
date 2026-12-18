import * as crypto from 'crypto';
import { BadRequestException } from '@nestjs/common';

/**
 * Temp-password generation + the shared password policy.
 *
 * Context: before this existed, every DTO in the API enforced nothing but
 * `@MinLength(8)` and an ADMIN typed a new teammate's password by hand — so the
 * admin knew it forever and nothing ever forced a change. Accounts created from
 * `POST /users` now get a SYSTEM-generated temp password plus
 * `User.mustChangePassword`, and the admin never chooses it.
 */

/**
 * Alphabet for generated passwords: A–Z a–z 2–9 with every look-alike removed
 * (no 0/O/o, no 1/l/I). These passwords get read off a screen or out of an email
 * and typed by hand, so a character that can be misread is a support ticket.
 *
 * 56 characters, so a 10-char password carries log2(56^10) ≈ 58 bits. Combined
 * with the 24-hour expiry and the existing lockout (failedLoginCount /
 * lockedUntil), that is far more than a guessing attack can reach.
 *
 * No symbols, deliberately: they add little entropy per character here, they get
 * mangled by some mail clients, and they are the main cause of mistyped
 * hand-copied passwords.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** How long a system-issued temp password stays usable. */
export const TEMP_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;

/** Minimum length for a password the USER chooses. Temp passwords are exactly 10. */
export const MIN_PASSWORD_LENGTH = 10;

/**
 * Passwords nobody may set. A real blocklist is tens of thousands of entries and
 * belongs in a dataset, not a source file — this is the short list of strings
 * people actually reach for first, plus the product's own name.
 */
const OBVIOUS = [
  'password', 'password1', 'password123', 'passw0rd',
  'welcome', 'welcome1', 'welcome123',
  'qwerty', 'qwerty123', 'asdfghjkl',
  'letmein', 'changeme', 'secret', 'iloveyou', 'admin123', 'administrator',
  'assetmon', 'assetmon1', 'assetmon123',
  '1234567890', '0123456789', '123456789', 'abc123456', 'abcdefghij',
];

/**
 * A cryptographically random password of `length` characters from ALPHABET.
 *
 * Rejection sampling, not `% ALPHABET.length`: 256 is not a multiple of 56, so
 * the modulo shortcut would make the first 32 characters of the alphabet ~14%
 * more likely than the rest. Bytes at or above the largest usable multiple of 56
 * (224) are discarded and redrawn instead, which keeps the distribution flat.
 */
export function generateTempPassword(length = 10): string {
  if (length < 1) throw new Error('length must be >= 1');
  const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length; // 224
  let out = '';
  while (out.length < length) {
    // Draw in batches so a short password is still one syscall in the common case.
    const bytes = crypto.randomBytes(length * 2);
    for (const b of bytes) {
      if (b >= limit) continue; // biased tail — redraw
      out += ALPHABET[b % ALPHABET.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** When a temp password issued now stops working. */
export function tempPasswordExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + TEMP_PASSWORD_TTL_MS);
}

/**
 * Validate a password the user chose for themselves. Throws BadRequestException
 * with a message meant to be shown as-is.
 *
 * Length and a small blocklist only — no character-class rules. Forcing an
 * uppercase/digit/symbol mix reliably produces `Password1!`, which is worse than
 * a longer passphrase on both entropy and memorability.
 *
 * Note what this CANNOT check: whether the new password equals the current one.
 * That needs the stored bcrypt hash, so the caller does it with `bcrypt.compare`
 * — see AuthService.setNewPassword and MeController.changePassword.
 */
export function assertPasswordPolicy(
  password: unknown,
  opts: { notEqualTo?: Array<string | null | undefined> } = {},
): asserts password is string {
  if (typeof password !== 'string' || password.length === 0) {
    throw new BadRequestException('Enter a password.');
  }
  // Blocklist BEFORE length, deliberately. `qwerty123` is both too short and too
  // obvious; telling someone to lengthen it invites `qwerty1234`, which is no
  // better. The guessability message is the one that changes their behaviour.
  if (OBVIOUS.includes(password.toLowerCase())) {
    throw new BadRequestException('That password is too easy to guess. Pick another.');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new BadRequestException(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  // No upper bound below bcrypt's: bcrypt silently truncates at 72 BYTES, so a
  // longer password would be accepted while only its first 72 bytes mattered —
  // better to say so than to pretend the rest counted.
  if (Buffer.byteLength(password, 'utf8') > 72) {
    throw new BadRequestException('Use 72 characters or fewer.');
  }
  if (/^\s|\s$/.test(password)) {
    throw new BadRequestException('Remove the space at the start or end.');
  }
  for (const other of opts.notEqualTo ?? []) {
    if (other && password === other) {
      throw new BadRequestException('Pick a password you have not used here before.');
    }
  }
}
