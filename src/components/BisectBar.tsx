import { useEffect } from 'react';
import { bisect, useBisect } from '../lib/bisect';
import { useRepo } from '../store/repoStore';

const action =
  'min-h-[32px] rounded-md border px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';

/** Shown while `git bisect` runs: what is checked out, how much is left, and the next step. */
export function BisectBar() {
  const repoPath = useRepo((s) => s.repoPath);
  const headHash = useRepo((s) => s.refs.headHash);
  const working = useRepo((s) => s.working);
  const rows = useRepo((s) => s.graph.rows);
  const state = useBisect((s) => (s.repo === repoPath ? s.state : null));
  useEffect(() => {
    void useBisect.getState().load(repoPath);
  }, [repoPath, headHash]);
  if (!state) return null;

  const subject = (hash: string | null) => rows.find((row) => row.commit.hash === hash)?.commit.subject;
  const select = (hash: string) => useRepo.getState().select(hash);
  const steps = state.remaining && state.remaining > 1 ? Math.ceil(Math.log2(state.remaining)) : 0;
  const busy = !!working;

  if (state.culprit)
    return (
      <div
        role="status"
        className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-success/30 bg-success/10 px-5 py-2 text-sm"
      >
        <span className="min-w-0 flex-1">
          First bad commit found:{' '}
          <button
            type="button"
            onClick={() => select(state.culprit!)}
            className="font-mono text-accent underline-offset-2 hover:underline"
          >
            {state.culprit.slice(0, 7)}
          </button>{' '}
          <span className="break-words">{subject(state.culprit) ?? ''}</span>
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void bisect('reset')}
          className={`${action} border-success/50 text-success hover:bg-success/10`}
        >
          Finish bisect
        </button>
      </div>
    );

  const missing = !state.bad ? 'bad' : !state.good.length ? 'good' : null;
  return (
    <div
      role="status"
      aria-label="Bisect in progress"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-warning/25 bg-warning/10 px-5 py-2 text-sm"
    >
      <span className="min-w-0 flex-1">
        <span className="font-medium text-warning">Bisecting.</span> Test{' '}
        <span className="font-mono text-text">{state.current.slice(0, 7)}</span>{' '}
        <span className="text-sub">{subject(state.current) ?? ''}</span>
        {missing ? (
          <span className="ml-1 text-sub">Mark a {missing} commit to begin narrowing down.</span>
        ) : (
          <span className="ml-1 text-sub">
            {state.remaining} commit{state.remaining === 1 ? '' : 's'} left
            {steps ? `, about ${steps} more step${steps === 1 ? '' : 's'}` : ''}.
          </span>
        )}
      </span>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Mark the checked-out commit">
        <button
          type="button"
          disabled={busy}
          onClick={() => void bisect('good')}
          className={`${action} border-success/50 text-success hover:bg-success/10`}
        >
          Good
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void bisect('bad')}
          className={`${action} border-danger/50 text-danger hover:bg-danger/10`}
        >
          Bad
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void bisect('skip')}
          title="This commit cannot be tested (for example it does not build)"
          className={`${action} border-surface text-text hover:bg-surface/60`}
        >
          Skip
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void bisect('reset')}
          title="Stop bisecting and return to the branch you started from"
          className={`${action} border-transparent text-sub hover:bg-surface/60`}
        >
          Stop
        </button>
      </div>
    </div>
  );
}
