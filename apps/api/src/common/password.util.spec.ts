import {
  generateTempPassword,
  tempPasswordExpiry,
  assertPasswordPolicy,
  TEMP_PASSWORD_TTL_MS,
  MIN_PASSWORD_LENGTH,
} from './password.util';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

describe('generateTempPassword', () => {
  it('is 10 characters by default', () => {
    expect(generateTempPassword()).toHaveLength(10);
  });

  it('honours an explicit length', () => {
    for (const n of [1, 4, 16, 40]) {
      expect(generateTempPassword(n)).toHaveLength(n);
    }
  });

  it('only ever emits characters from the alphabet', () => {
    // The rejection-sampling loop indexes the alphabet; an off-by-one in `limit`
    // would surface here as an undefined-derived character.
    for (let i = 0; i < 500; i++) {
      for (const ch of generateTempPassword(20)) {
        expect(ALPHABET).toContain(ch);
      }
    }
  });

  it('never emits a look-alike character', () => {
    // These get read off a screen and typed by hand.
    const joined = Array.from({ length: 500 }, () => generateTempPassword(20)).join('');
    for (const bad of ['0', 'O', 'o', '1', 'l', 'I']) {
      expect(joined).not.toContain(bad);
    }
  });

  it('does not repeat across many draws', () => {
    const seen = new Set(Array.from({ length: 1000 }, () => generateTempPassword()));
    expect(seen.size).toBe(1000);
  });

  it('uses the whole alphabet, not just its first 32 characters', () => {
    // Guards the reason rejection sampling exists. With `% ALPHABET.length` over a
    // raw byte the tail of the alphabet is ~14% rarer, but it still appears — so a
    // presence check is not enough. Over 2000*12 draws every character should land
    // within a loose band of the expected count; modulo bias pushes the first 32
    // well above it and the rest well below.
    const sample = Array.from({ length: 2000 }, () => generateTempPassword(12)).join('');
    const expected = sample.length / ALPHABET.length;
    for (const ch of ALPHABET) {
      const n = sample.split(ch).length - 1;
      expect(n).toBeGreaterThan(expected * 0.6);
      expect(n).toBeLessThan(expected * 1.4);
    }
  });

  it('refuses a nonsensical length', () => {
    expect(() => generateTempPassword(0)).toThrow();
  });
});

describe('tempPasswordExpiry', () => {
  it('is 24 hours out', () => {
    const from = new Date('2026-12-18T10:00:00.000Z');
    expect(tempPasswordExpiry(from).getTime() - from.getTime()).toBe(TEMP_PASSWORD_TTL_MS);
    expect(TEMP_PASSWORD_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });
});

describe('assertPasswordPolicy', () => {
  const ok = 'correct horse battery';

  it('accepts a reasonable password', () => {
    expect(() => assertPasswordPolicy(ok)).not.toThrow();
  });

  it('rejects empty and non-string input', () => {
    expect(() => assertPasswordPolicy('')).toThrow(/Enter a password/);
    expect(() => assertPasswordPolicy(undefined)).toThrow(/Enter a password/);
    expect(() => assertPasswordPolicy(12345678901 as any)).toThrow(/Enter a password/);
  });

  it(`rejects anything shorter than ${MIN_PASSWORD_LENGTH}`, () => {
    expect(() => assertPasswordPolicy('a'.repeat(MIN_PASSWORD_LENGTH - 1))).toThrow(/at least 10/);
    expect(() => assertPasswordPolicy('a'.repeat(MIN_PASSWORD_LENGTH))).not.toThrow();
  });

  it('rejects more than 72 bytes, because bcrypt silently truncates there', () => {
    expect(() => assertPasswordPolicy('a'.repeat(72))).not.toThrow();
    expect(() => assertPasswordPolicy('a'.repeat(73))).toThrow(/72 characters or fewer/);
    // Counted in BYTES, not characters: 24 three-byte characters is already 72.
    expect(() => assertPasswordPolicy('✅'.repeat(25))).toThrow(/72 characters or fewer/);
  });

  it('rejects a leading or trailing space', () => {
    expect(() => assertPasswordPolicy(` ${ok}`)).toThrow(/space at the start or end/);
    expect(() => assertPasswordPolicy(`${ok} `)).toThrow(/space at the start or end/);
    // An interior space is the whole point of a passphrase.
    expect(() => assertPasswordPolicy(ok)).not.toThrow();
  });

  it('rejects the obvious ones, case-insensitively', () => {
    for (const bad of ['password123', 'PASSWORD123', 'Welcome123', 'assetmon123', 'qwerty123', '1234567890']) {
      expect(() => assertPasswordPolicy(bad)).toThrow(/too easy to guess/);
    }
  });

  it('rejects a password the caller says was already used', () => {
    expect(() => assertPasswordPolicy(ok, { notEqualTo: ['something else', ok] })).toThrow(/not used here before/);
    expect(() => assertPasswordPolicy(ok, { notEqualTo: [null, undefined, 'other'] })).not.toThrow();
  });

  it('accepts every password it generates itself', () => {
    // A generated temp password must satisfy the policy, or an admin could create
    // an account whose password the user is then forbidden from re-entering.
    for (let i = 0; i < 200; i++) {
      expect(() => assertPasswordPolicy(generateTempPassword())).not.toThrow();
    }
  });
});
