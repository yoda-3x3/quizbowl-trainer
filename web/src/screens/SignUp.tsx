/**
 * Sign-up screen. Same shape as SignIn, with a client-side password confirmation,
 * a birth year (accounts are 13+) and a required Terms of Service checkbox.
 *
 * Username rules mirror the server (`/^[a-z0-9_]+$/i`, 3-32 characters); the
 * client-side check is only a hint and the server is still the source of truth.
 */

import { useReducer, useState, type FormEvent } from 'react';
import { Button, Field, Sheet, TextInput } from '../ui';
import { useAuth } from '../auth';
import { ageGateError } from '../../workers/room/terms';
import TeamPicker from '../TeamPicker';
import {
  choiceIsValid,
  initialTeamPicker,
  isTeamError,
  pickerChoice,
  signupTeamFields,
  teamErrorText,
  teamPickerReducer,
} from '../teams';

export interface SignUpProps {
  onDone?(): void;
  onSwitchToSignIn?(): void;
  onCancel?(): void;
}

const USERNAME_RE = /^[a-z0-9_]+$/i;

function usernameHint(u: string): string | null {
  if (u.length === 0) return null;
  if (u.length < 3) return 'Username is too short.';
  if (u.length > 32) return 'Username is too long.';
  if (!USERNAME_RE.test(u))
    return 'Use letters, digits and underscores only.';
  return null;
}

function passwordHint(p: string): string | null {
  if (p.length === 0) return null;
  if (p.length < 8) return 'Password needs at least 8 characters.';
  return null;
}

/** Inline hint for the birth year field; the server re-checks with the same rule. */
export function birthYearHint(raw: string, now: number = Date.now()): string | null {
  // No complaint while the year is still being typed.
  if (raw.length < 4) return null;
  if (!/^\d{4}$/.test(raw)) return 'Enter a valid birth year.';
  return ageGateError(Number(raw), now);
}

export default function SignUp({ onDone, onSwitchToSignIn, onCancel }: SignUpProps) {
  const auth = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamState, teamDispatch] = useReducer(teamPickerReducer, initialTeamPicker);
  const teamChoice = pickerChoice(teamState);

  const uHint = usernameHint(username);
  const pHint = passwordHint(password);
  const cMismatch = confirm.length > 0 && confirm !== password;
  const yHint = birthYearHint(birthYear);
  const yearOk = birthYear.length === 4 && yHint === null;

  const canSubmit =
    username.trim().length >= 3 &&
    password.length >= 8 &&
    confirm === password &&
    yearOk &&
    agreed &&
    choiceIsValid(teamChoice) &&
    !submitting;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setLocalError(null);
    setTeamError(null);
    try {
      await auth.signUp(username.trim(), password, {
        acceptTerms: agreed,
        birthYear: Number(birthYear),
        ...signupTeamFields(teamChoice),
      });
      onDone?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign-up failed.';
      if (teamChoice.kind !== 'none' && isTeamError(message)) {
        setTeamError(teamErrorText(message));
      } else {
        setLocalError(message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet
      title="Create an account"
      aside={
        onCancel ? (
          <Button variant="ghost" small onClick={onCancel}>
            Cancel
          </Button>
        ) : null
      }
    >
      <form onSubmit={submit}>
        <Field
          label="username"
          error={Boolean(uHint)}
          hint={
            uHint ?? '3 to 32 characters, letters, digits and underscores.'
          }
        >
          <TextInput
            autoFocus
            autoComplete="username"
            value={username}
            maxLength={32}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field
          label="password"
          error={Boolean(pHint)}
          hint={pHint ?? 'At least 8 characters.'}
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Field
          label="confirm password"
          error={cMismatch}
          success={confirm.length > 0 && confirm === password && password.length >= 8}
          hint={
            cMismatch
              ? 'The two passwords do not match.'
              : confirm.length > 0 && confirm === password && password.length >= 8
                ? 'Passwords match.'
                : undefined
          }
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <Field
          label="birth year"
          error={Boolean(yHint)}
          hint={yHint ?? 'You need to be 13 or older to make an account.'}
        >
          <TextInput
            inputMode="numeric"
            autoComplete="bday-year"
            pattern="[0-9]{4}"
            maxLength={4}
            placeholder="YYYY"
            value={birthYear}
            onChange={(e) => setBirthYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
          />
        </Field>
        <TeamPicker
          state={teamState}
          dispatch={(action) => {
            setTeamError(null);
            teamDispatch(action);
          }}
          error={teamError}
          disabled={submitting}
        />
        <label className="row tiny" style={{ gap: 8 }}>
          <input
            type="checkbox"
            required
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <span>
            I agree to the{' '}
            <a href="#/terms">Terms of Service</a>
          </span>
        </label>
        {localError ? (
          <p className="banner banner--warn">{localError}</p>
        ) : null}
        <div className="row">
          <Button variant="primary" type="submit" disabled={!canSubmit}>
            {submitting ? 'Creating…' : 'Create account'}
          </Button>
          {onSwitchToSignIn ? (
            <Button variant="ghost" onClick={onSwitchToSignIn} disabled={submitting}>
              I already have one
            </Button>
          ) : null}
        </div>
      </form>
    </Sheet>
  );
}
