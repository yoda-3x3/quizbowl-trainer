/**
 * Team picker shared by SignUp and the Settings "Team" section.
 *
 * Controlled: the parent owns the reducer state (`teamPickerReducer` in
 * teams.ts) and reads the choice with `pickerChoice`. The component only runs
 * the debounced search and renders. Nothing is fetched until the player types,
 * so the sign-up screen still renders without touching the network.
 */

import { useEffect, useRef, type Dispatch } from 'react';
import { Button, Field, TextInput } from './ui';
import {
  TEAM_NAME_MAX,
  TEAM_PLACE_MAX,
  TEAM_SEARCH_DEBOUNCE_MS,
  memberCountLabel,
  searchTeams,
  teamLabel,
  teamNameHint,
  teamPlace,
  type TeamPickerAction,
  type TeamPickerState,
} from './teams';

export interface TeamPickerProps {
  state: TeamPickerState;
  dispatch: Dispatch<TeamPickerAction>;
  /** Server error about the team (e.g. a filtered name). */
  error?: string | null;
  disabled?: boolean;
}

export default function TeamPicker({ state, dispatch, error, disabled }: TeamPickerProps) {
  const q = state.query;
  // The parent may pass a fresh dispatch wrapper each render; the search must
  // only restart when the query changes.
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  useEffect(() => {
    const dispatch = dispatchRef.current;
    if (q.trim() === '') return;
    let live = true;
    const t = setTimeout(() => {
      dispatch({ type: 'loading', query: q });
      searchTeams(q)
        .then((results) => {
          if (live) dispatch({ type: 'results', query: q, results });
        })
        .catch((err: unknown) => {
          if (live)
            dispatch({
              type: 'error',
              query: q,
              error: err instanceof Error ? err.message : 'Search failed.',
            });
        });
    }, TEAM_SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  const nameHint = teamNameHint(state.request.name);
  const showList = !state.requestOpen && q.trim() !== '';

  return (
    <div className="team-picker">
      {state.requestOpen ? null : (
        <Field
          label="team (optional)"
          error={Boolean(error) && !state.requestOpen}
          hint={
            error && !state.requestOpen
              ? error
              : state.selected
                ? undefined
                : 'Search by school or city.'
          }
        >
          {state.selected ? (
            <div
              className="row team-picker__selected"
              style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}
            >
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <strong>{state.selected.name}</strong>
                {teamPlace(state.selected) ? (
                  <span className="tiny muted"> — {teamPlace(state.selected)}</span>
                ) : null}
              </span>
              <Button
                small
                variant="ghost"
                disabled={disabled}
                onClick={() => dispatch({ type: 'clear' })}
              >
                No team
              </Button>
            </div>
          ) : (
            <TextInput
              type="search"
              value={q}
              maxLength={TEAM_NAME_MAX}
              placeholder="No team"
              aria-label="Search teams"
              autoComplete="off"
              disabled={disabled}
              onChange={(e) => dispatch({ type: 'query', query: e.target.value })}
            />
          )}
        </Field>
      )}

      {showList ? (
        <ul
          className="team-picker__results"
          role="listbox"
          aria-label="Teams"
          style={{
            listStyle: 'none',
            margin: '0 0 8px',
            padding: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {state.loading && state.resultsFor !== q ? (
            <li className="tiny muted">Searching.</li>
          ) : state.resultsFor === q && state.results.length === 0 ? (
            <li className="tiny muted">No teams match.</li>
          ) : (
            state.results.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  disabled={disabled}
                  onClick={() => dispatch({ type: 'pick', team: t })}
                  style={{
                    width: '100%',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    gap: 8,
                    padding: '6px 10px',
                    borderRadius: 'var(--radius)',
                    border: '1px solid var(--line)',
                    background: 'var(--panel-2)',
                    color: 'var(--ink)',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{teamLabel(t)}</span>
                  <span className="tiny muted" style={{ flex: '0 0 auto' }}>
                    {memberCountLabel(t.memberCount)}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}

      {state.requestOpen ? (
        <div className="team-picker__request">
          <Field
            label="team name"
            error={Boolean(nameHint) || Boolean(error)}
            hint={nameHint ?? error ?? "We'll review it and add it to the list."}
          >
            <TextInput
              value={state.request.name}
              maxLength={TEAM_NAME_MAX}
              required
              disabled={disabled}
              onChange={(e) =>
                dispatch({ type: 'requestField', field: 'name', value: e.target.value })
              }
            />
          </Field>
          <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 60%', minWidth: 0 }}>
              <Field label="city">
                <TextInput
                  value={state.request.city}
                  maxLength={TEAM_PLACE_MAX}
                  autoComplete="address-level2"
                  disabled={disabled}
                  onChange={(e) =>
                    dispatch({ type: 'requestField', field: 'city', value: e.target.value })
                  }
                />
              </Field>
            </div>
            <div style={{ flex: '1 1 40%', minWidth: 0 }}>
              <Field label="state / region">
                <TextInput
                  value={state.request.region}
                  maxLength={TEAM_PLACE_MAX}
                  autoComplete="address-level1"
                  disabled={disabled}
                  onChange={(e) =>
                    dispatch({ type: 'requestField', field: 'region', value: e.target.value })
                  }
                />
              </Field>
            </div>
          </div>
        </div>
      ) : null}

      <div className="row">
        <Button
          small
          variant="ghost"
          disabled={disabled}
          aria-expanded={state.requestOpen}
          onClick={() => dispatch({ type: state.requestOpen ? 'closeRequest' : 'openRequest' })}
        >
          {state.requestOpen ? 'Search the list instead' : "My team isn't listed"}
        </Button>
      </div>
    </div>
  );
}
