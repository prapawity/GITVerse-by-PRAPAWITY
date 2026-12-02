import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { desktopApi } from '../platform/api';
import { useRepo } from '../store/repoStore';
import { askConfirm } from './Dialogs';

type Commit = { hash: string; subject: string };
type Plan = { branch: string; head: string; base: string; upstream: string; commits: Commit[] };
type Entry = Commit & { action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop'; message: string };

/** Plan an interactive rebase of the unpublished commits after `base`, then run it. */
export function RebasePreview({ repo, base, onClose }: { repo: string; base: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    desktopApi()
      .rebasePreview(repo, base)
      .then((result: Plan) => {
        if (!active) return;
        setPlan(result);
        setEntries(result.commits.map((commit) => ({ ...commit, action: 'pick', message: commit.subject })));
      })
      .catch((err: Error) => {
        if (active) setError(String(err.message).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
      });
    return () => {
      active = false;
    };
  }, [repo, base]);
  const firstIncluded = entries.find((entry) => entry.action !== 'drop');
  const invalid = !firstIncluded || firstIncluded.action === 'squash' || firstIncluded.action === 'fixup';
  const missingMessage = entries.some((entry) => entry.action === 'reword' && !entry.message.trim());
  const unchanged =
    !!plan && entries.every((entry, index) => entry.action === 'pick' && entry.hash === plan.commits[index]?.hash);
  const start = async () => {
    if (!plan || invalid || missingMessage || unchanged) return;
    const ok = await askConfirm(
      'Start interactive rebase',
      `Rewrite ${entries.length} commit${entries.length === 1 ? '' : 's'} on ${plan.branch}? New commits replace the old ones. If Git stops on a conflict, resolve it and continue from the conflict panel, or abort to go back.`,
      { label: 'Start rebase', danger: true },
    );
    if (!ok) return;
    onClose();
    await useRepo.getState().exec(
      'rebaseInteractive',
      plan.base,
      plan.head,
      entries.map(({ hash, action, message }) => (action === 'reword' ? { hash, action, message } : { hash, action })),
    );
  };
  const move = (index: number, direction: number) =>
    setEntries((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="glass-context-menu m-auto max-h-[min(760px,90vh)] w-[min(760px,calc(100vw-32px))] overflow-hidden rounded-xl p-0 text-text backdrop:bg-black/65"
      aria-labelledby="rebase-preview-title"
    >
      <header className="glass-detail-header flex items-start gap-4 border-b border-surface p-5">
        <div className="min-w-0 flex-1">
          <h2 id="rebase-preview-title" className="text-lg font-semibold">
            Interactive rebase
          </h2>
          <p className="mt-1 text-sm text-sub">
            Reorder, reword, combine or drop commits. Nothing changes until you start the rebase.
          </p>
        </div>
        <button type="button" aria-label="Close interactive rebase" onClick={onClose} className="btn-ghost p-2">
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="max-h-[calc(90vh-100px)] overflow-y-auto p-5">
        {error && (
          <p
            role="alert"
            className="whitespace-pre-wrap rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger"
          >
            {error}
          </p>
        )}
        {!plan && !error && (
          <p role="status" className="text-sub">
            Checking history…
          </p>
        )}
        {plan && (
          <>
            <p className="text-sm text-sub">
              {plan.branch} after <span className="font-mono text-text">{plan.base.slice(0, 7)}</span>, checked against{' '}
              {plan.upstream}. Commits are shown oldest first.
            </p>
            <ol className="mt-4 space-y-2" aria-label="Proposed commit order">
              {entries.map((entry, index) => (
                <li
                  key={entry.hash}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-surface bg-crust/50 p-2"
                >
                  <select
                    aria-label={`Action for ${entry.hash.slice(0, 7)} ${entry.subject}`}
                    value={entry.action}
                    onChange={(event) =>
                      setEntries((old) =>
                        old.map((item) =>
                          item.hash === entry.hash ? { ...item, action: event.target.value as Entry['action'] } : item,
                        ),
                      )
                    }
                    className="min-h-[36px] rounded-md border border-surface bg-mantle px-2 text-sm"
                  >
                    <option value="pick">Pick</option>
                    <option value="reword">Reword</option>
                    <option value="squash">Squash</option>
                    <option value="fixup">Fixup</option>
                    <option value="drop">Drop</option>
                  </select>
                  <div className="min-w-[160px] flex-1">
                    <span className="mr-2 font-mono text-xs text-accent">{entry.hash.slice(0, 7)}</span>
                    <span className={`break-words text-sm ${entry.action === 'drop' ? 'text-sub line-through' : ''}`}>
                      {entry.subject}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                    aria-label={`Move ${entry.subject} earlier`}
                    className="rounded p-2 hover:bg-surface disabled:opacity-30"
                  >
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={index === entries.length - 1}
                    onClick={() => move(index, 1)}
                    aria-label={`Move ${entry.subject} later`}
                    className="rounded p-2 hover:bg-surface disabled:opacity-30"
                  >
                    <ArrowDown size={16} aria-hidden />
                  </button>
                  {entry.action === 'reword' && (
                    <textarea
                      aria-label={`New message for ${entry.hash.slice(0, 7)}`}
                      value={entry.message}
                      rows={Math.min(6, Math.max(2, entry.message.split('\n').length))}
                      onChange={(event) =>
                        setEntries((old) =>
                          old.map((item) =>
                            item.hash === entry.hash ? { ...item, message: event.target.value } : item,
                          ),
                        )
                      }
                      aria-invalid={!entry.message.trim()}
                      className="w-full basis-full rounded-md border border-surface bg-mantle px-2 py-1.5 text-sm outline-none focus:border-accent"
                    />
                  )}
                </li>
              ))}
            </ol>
            {invalid && (
              <p role="status" className="mt-3 text-sm text-warning">
                Keep at least one commit, and start with Pick or Reword before Squash or Fixup.
              </p>
            )}
            {missingMessage && (
              <p role="status" className="mt-3 text-sm text-warning">
                Enter a message for every reworded commit.
              </p>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              <p className="mr-auto text-xs text-sub">Squash keeps both messages; Fixup keeps only the earlier one.</p>
              <button type="button" onClick={onClose} className="btn-ghost min-h-[36px] px-4 py-2">
                Cancel
              </button>
              <button
                type="button"
                disabled={invalid || missingMessage || unchanged}
                title={unchanged ? 'Change at least one commit first' : undefined}
                onClick={() => void start()}
                className="btn-primary min-h-[36px] px-4 py-2"
              >
                Start rebase
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
