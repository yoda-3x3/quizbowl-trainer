/**
 * Terms of Service version and the signup age gate.
 *
 * Shared by the Worker (auth.ts) and the client (src/auth.ts, TermsGate,
 * the Terms page), so it must stay free of Worker-only types.
 */

/** Bump when the Terms change; signed-in users are asked to accept again. */
export const TOS_VERSION = '2026-11-29';

/** Youngest age allowed to make an account. */
export const MIN_AGE = 13;

/** Oldest birth year accepted as plausible. */
export const MIN_BIRTH_YEAR = 1900;

/**
 * Checks a signup birth year against `now` (unix ms). Age is the calendar
 * difference in years, so someone born in (currentYear - 13) passes.
 * Returns an error message, or null when the year is allowed.
 */
export function ageGateError(birthYear: unknown, now: number): string | null {
  const currentYear = new Date(now).getUTCFullYear();
  if (
    typeof birthYear !== 'number' ||
    !Number.isInteger(birthYear) ||
    birthYear < MIN_BIRTH_YEAR ||
    birthYear > currentYear
  ) {
    return 'Enter a valid birth year.';
  }
  if (currentYear - birthYear < MIN_AGE) {
    return 'You must be at least 13 to make an account.';
  }
  return null;
}
