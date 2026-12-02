import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { createPortal } from 'react-dom';
import { askChoice, askConfirm, askFlow, askText } from './Dialogs';
import { bisect, useBisect } from '../lib/bisect';
import { useRepo } from '../store/repoStore';
import { checkoutRemoteWithSparseRecovery } from '../lib/checkoutRemoteFlow';
import { groupRefs } from '../lib/refGroups';
import { desktopApi } from '../platform/api';
import { useSettings } from '../store/settingsStore';
import { refKey } from '../lib/historyScope';
import { branchMaterial, commitMaterial, useExplain } from '../lib/aiTask';
import { consecutiveRange } from './CombinedChanges';

const api = () => desktopApi();

/** git@host:o/r.git | https://[user@]host/o/r.git  ->  https://host/o/r */
export function webUrl(remote: string): string | null {
  let m =
    /^git@([^:]+):(.+?)(?:\.git)?$/.exec(remote) ??
    /^ssh:\/\/(?:[^@]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?$/.exec(remote);
  if (!m) m = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(remote);
  return m ? `https://${m[1]}/${m[2]}` : null;
}
const commitLink = (base: string, hash: string) =>
  /gitlab/i.test(base)
    ? `${base}/-/commit/${hash}`
    : /bitbucket/i.test(base)
      ? `${base}/commits/${hash}`
      : `${base}/commit/${hash}`;

type Item = { label: string; run?: () => void; danger?: boolean; sub?: Item[]; blocked?: boolean } | '-';

/** Commands that move HEAD or rewrite history cannot run while a merge, rebase, cherry-pick or revert is in progress. */
const BUSY = /^(Checkout|Cherry pick|Rebase|Reset|Revert|Squash|Merge|Fast-forward|Pull|Bisect from)\b/;
const BUSY_HINT = 'Finish or abort the current Git operation first';

export function CommitMenu({
  x,
  y,
  hash,
  hashes,
  current,
  targetRef,
  onPush,
  onClose,
}: {
  x: number;
  y: number;
  hash: string;
  hashes?: string[];
  current: string;
  targetRef?: { name: string; kind: 'local' | 'remote' };
  onPush: () => void;
  onClose: () => void;
}) {
  const { repoPath, exec, deleteBothBranches, checkout, toast, track, refs, graph, action, operation } = useRepo();
  const [open, setOpen] = useState<number | null>(null);
  // submenus fly out beside their item (rendered at the document level so the scrolling menu cannot clip them)
  const [flyout, setFlyout] = useState<{ top: number; left: number } | null>(null);
  const openSub = (i: number | null, anchor?: HTMLElement | null) => {
    setOpen(i);
    if (i === null || !anchor) return setFlyout(null);
    const rect = anchor.getBoundingClientRect();
    const width = 280;
    const right = rect.right + 6;
    const left = right + width > window.innerWidth - 8 ? rect.left - width - 6 : right;
    setFlyout({ top: rect.top - 6, left: Math.max(8, left) });
  };
  const short = hash.slice(0, 7);
  const bisecting = useBisect((s) => s.state);
  const commitOf = (h: string) => graph.rows.find((row) => row.commit.hash === h)?.commit;
  const revertCommit = async () => {
    const parents = commitOf(hash)?.parents ?? [];
    if (parents.length < 2) return exec('revert', hash);
    const describe = (parent: string, index: number) => {
      const commit = commitOf(parent);
      const branch = groupRefs(commit?.refs ?? []).find((group) => group.ref.kind !== 'tag')?.ref.name;
      return {
        value: String(index + 1),
        label: `${index === 0 ? 'Keep the line it was merged into' : 'Keep the merged-in line'}: ${parent.slice(0, 7)}${branch ? ` (${branch})` : ''}`,
        detail: commit?.subject ?? 'Not loaded in the graph',
      };
    };
    const choice = await askChoice(
      'Revert merge commit',
      `${short} is a merge. A revert undoes what one side brought in, so choose the parent whose history stays. Usually that is the first one: the branch the work was merged into.`,
      parents.map(describe),
      'Revert merge',
    );
    if (choice) await exec('revert', hash, Number(choice));
  };
  const attempt = (fn: () => Promise<void>) => async () => {
    try {
      await fn();
    } catch (e: any) {
      useRepo.setState({ error: e.message });
    }
  };
  const sure =
    (title: string, msg: string, label: string, run: () => void, danger = false) =>
    async () => {
      if (await askConfirm(title, msg, { label, danger })) run();
    };
  const bisectItems: Item[] = bisecting
    ? [
        { label: `Bisect: mark ${short} as good`, run: () => void bisect('good', hash) },
        { label: `Bisect: mark ${short} as bad`, run: () => void bisect('bad', hash) },
        { label: `Bisect: skip ${short}`, run: () => void bisect('skip', hash) },
      ]
    : [
        {
          label: 'Bisect from here…',
          run: sure(
            'Find the commit that introduced a problem',
            `Treat ${short} as good (works) and ${current || 'HEAD'} as bad (broken)? Git checks out commits in between one at a time; you mark each as good or bad until the first bad commit is found. Your branch is restored when you stop.`,
            'Start bisect',
            () => void bisect('start', 'HEAD', hash),
          ),
        },
      ];

  const commitRefs = graph.rows.find((row) => row.commit.hash === hash)?.commit.refs ?? [];
  const displayed = groupRefs(commitRefs).find((group) => group.ref.current) ?? groupRefs(commitRefs)[0];
  const ref =
    targetRef ??
    (displayed && (displayed.ref.kind === 'local' || displayed.ref.kind === 'remote') ? displayed.ref : undefined);
  const refName = ref?.name;
  const isCurrent = ref?.kind === 'local' && refName === current;
  const localName = ref?.kind === 'remote' ? refName!.slice(refName!.indexOf('/') + 1) : refName;
  const pairedLocal = localName && refs.local.find((branch) => branch.name === localName);
  const pairedRemote =
    pairedLocal &&
    (ref?.kind === 'remote'
      ? refs.remote.find((branch) => branch.name === refName)
      : (refs.remote.find((branch) => branch.name === `origin/${pairedLocal.name}`) ??
        refs.remote.find((branch) => branch.name.endsWith(`/${pairedLocal.name}`))));
  const sameTip = !!pairedLocal && !!pairedRemote && pairedLocal.hash === pairedRemote.hash;
  const deleteLocal = (name: string) => async () => {
    if (
      !(await askConfirm(
        'Delete local branch',
        `Delete local branch ${name}? If Git cannot verify that it was merged, GITVerse by PRAPAWITY will ask before force deleting it.`,
        { label: 'Delete local', danger: true },
      ))
    )
      return;
    const selectedRepo = repoPath;
    if (!selectedRepo) return;
    let deleted = false;
    await track(
      'Deleting branch…',
      async () => {
        try {
          await api().deleteBranch(selectedRepo, name);
        } catch (error) {
          const message = String((error as Error)?.message ?? error).replace(
            /^Error invoking remote method '[^']*': (Error: )?/,
            '',
          );
          if (!/not fully merged|not merged into the current branch or any fetched remote branch/i.test(message))
            throw error;
          const force = await askConfirm(
            'Branch is not verified as merged',
            `${message}\n\nForce deleting removes the local branch reference. Commits may eventually be pruned if no other branch, tag, or reflog entry refers to them.`,
            { label: 'Force delete local', danger: true },
          );
          if (!force || useRepo.getState().repoPath !== selectedRepo) return;
          await api().deleteBranch(selectedRepo, name, true);
        }
        if (useRepo.getState().repoPath === selectedRepo) {
          await useRepo.getState().refresh();
          deleted = true;
        }
      },
      { blocking: false, fail: 'Could not delete the branch' },
    );
    if (deleted) useRepo.getState().notify('success', `Deleted branch “${name}”`);
  };
  const deleteRemote = (name: string) =>
    sure(
      'Delete remote branch',
      `Delete remote branch ${name} from its origin? This cannot be undone.`,
      'Delete remote',
      () => exec('deleteRemoteBranch', name),
      true,
    );
  // everyday actions stay at the top; the rest is grouped into submenus that open on hover or click
  const graphVisibility = (): Item[] => {
    if (!repoPath || !ref || !refName || (ref.kind !== 'local' && ref.kind !== 'remote')) return [];
    const key = refKey(ref.kind, refName);
    const settings = useSettings.getState();
    const hidden = (settings.graphHidden[repoPath] ?? []).includes(key);
    const solo = (settings.graphSolo[repoPath] ?? []).includes(key);
    return [
      {
        label: hidden ? `Show ${refName} in graph` : `Hide ${refName} in graph`,
        run: () => settings.setRefVisibility(repoPath, key, hidden ? 'show' : 'hide'),
      },
      {
        label: solo ? `Stop solo ${refName}` : `Solo ${refName}`,
        run: () => settings.setRefVisibility(repoPath, key, solo ? 'unsolo' : 'solo'),
      },
    ];
  };
  const branchItems: Item[] =
    ref && refName
      ? [
          ...(isCurrent
            ? [{ label: 'Pull', run: () => action('pull') }, { label: 'Push', run: onPush }, '-' as const]
            : [
                {
                  label: `Fast-forward ${current} to ${refName}`,
                  run: sure('Fast-forward', `Fast-forward ${current} to ${refName}?`, 'Fast-forward', () =>
                    exec('merge', refName, false, true),
                  ),
                },
                {
                  label: `Merge ${refName} into ${current}`,
                  run: sure('Merge', `Merge ${refName} into ${current}?`, 'Merge', () => exec('merge', refName)),
                },
                {
                  label: `Rebase ${current} onto ${refName}`,
                  run: sure('Rebase', `Rebase ${current} onto ${refName}?`, 'Rebase', () =>
                    exec('rebaseOnto', refName),
                  ),
                },
                '-' as const,
                {
                  label: `Checkout ${refName}`,
                  run: () => (ref.kind === 'local' ? checkout(refName) : checkoutRemoteWithSparseRecovery(refName)),
                },
                '-' as const,
              ]),
          {
            label: `Branch ${refName}`,
            sub: [
              {
                label: `Create branch from ${refName}`,
                run: async () => {
                  const n = await askFlow(
                    refs.local.map((b) => b.name),
                    refName,
                  );
                  if (n) exec('branchAt', n, hash);
                },
              },
              ...(sameTip && !pairedLocal.current
                ? [
                    { label: `Delete local ${pairedLocal.name}`, danger: true, run: deleteLocal(pairedLocal.name) },
                    { label: `Delete remote ${pairedRemote.name}`, danger: true, run: deleteRemote(pairedRemote.name) },
                    {
                      label: `Delete both ${pairedLocal.name}`,
                      danger: true,
                      run: sure(
                        'Delete both branches',
                        `Delete local branch ${pairedLocal.name} and remote branch ${pairedRemote.name}? The local branch is checked first and must be fully merged. If remote deletion fails afterwards, the local branch will already be deleted.`,
                        'Delete both',
                        () => deleteBothBranches(pairedLocal.name, pairedRemote.name),
                        true,
                      ),
                    },
                  ]
                : ref.kind === 'local' && !isCurrent
                  ? [{ label: `Delete ${refName}`, danger: true, run: deleteLocal(refName) }]
                  : ref.kind === 'remote'
                    ? [{ label: `Delete remote ${refName}`, danger: true, run: deleteRemote(refName) }]
                    : []),
              ...(ref.kind === 'local'
                ? [
                    {
                      label: `Rename ${refName}…`,
                      run: async () => {
                        const next = await askText(`Rename ${refName}`, 'New branch name', refName);
                        if (next && next.trim() && next.trim() !== refName) exec('renameBranch', refName, next.trim());
                      },
                    },
                  ]
                : []),
              {
                label: 'Explain changes with AI',
                run: () => {
                  const fallback = ['main', 'master', 'develop'].find(
                    (b) => b !== refName && refs.local.some((l) => l.name === b),
                  );
                  const base = isCurrent || !current ? fallback : current;
                  if (!base) {
                    useRepo.getState().notify('info', 'Nothing to compare with', 'Check out another branch first.');
                    return;
                  }
                  useExplain.getState().open({
                    title: `Explain ${refName}`,
                    subtitle: `What it brings compared with ${base}`,
                    material: () => branchMaterial(repoPath!, base, refName),
                  });
                },
              },
              {
                label: 'Copy branch name',
                run: attempt(async () => {
                  await navigator.clipboard.writeText(refName);
                  toast('Branch name copied');
                }),
              },
            ].filter(Boolean) as Item[],
          },
          ...(graphVisibility().length ? [{ label: 'Graph', sub: graphVisibility() }] : []),
          '-' as const,
        ]
      : [];

  const selected =
    hashes && hashes.length > 1
      ? graph.rows.filter((row) => hashes.includes(row.commit.hash)).map((row) => row.commit.hash)
      : [];
  const stash = refs.stashes.find((entry) => entry.hash === hash);
  const items: Item[] = stash
    ? (['apply', 'pop', 'drop'] as const).map((stashAction) => ({
        label: `${stashAction[0].toUpperCase()}${stashAction.slice(1)} stash`,
        danger: stashAction === 'drop',
        run: sure(
          `${stashAction[0].toUpperCase()}${stashAction.slice(1)} stash?`,
          `${stash.message}\n\n${
            stashAction === 'drop'
              ? 'Permanently remove this stash and its saved changes.'
              : stashAction === 'pop'
                ? 'Apply the saved changes and remove the stash only if applying succeeds.'
                : 'Apply the saved changes and keep the stash entry.'
          }`,
          `${stashAction[0].toUpperCase()}${stashAction.slice(1)} stash`,
          () => exec('stashAction', stash.hash, stashAction),
          stashAction === 'drop',
        ),
      }))
    : [
        ...(selected.length > 1
          ? [
              {
                label: `Squash ${selected.length} commits`,
                run: async () => {
                  const repo = repoPath;
                  const message = await askText('Squash commits', 'New commit message');
                  if (!message) return;
                  if (
                    !(await askConfirm(
                      'Squash commits',
                      `Replace ${selected.length} selected commits on ${current} with one commit? This rewrites history and uses the current commit identity. If already pushed, the remote may need a force push.`,
                      { label: 'Squash commits', danger: true },
                    ))
                  )
                    return;
                  if (useRepo.getState().repoPath !== repo) {
                    useRepo.getState().notify('error', 'Squash cancelled', 'The active repository changed.');
                    return;
                  }
                  await exec('squashCommits', selected, message);
                },
              },
              {
                label: `Copy ${selected.length} commit SHAs`,
                run: attempt(async () => {
                  await navigator.clipboard.writeText(selected.join('\n'));
                  toast('Commit SHAs copied');
                }),
              },
              '-' as const,
            ]
          : branchItems),
        {
          label: selected.length > 1 ? `Explain ${selected.length} commits with AI` : 'Explain commit with AI',
          run: () => {
            const hashes = selected.length > 1 ? selected : [hash];
            const range = consecutiveRange(hashes, graph.rows);
            useExplain.getState().open({
              title: hashes.length > 1 ? `Explain ${hashes.length} commits` : 'Explain commit',
              subtitle: hashes.length > 1 ? undefined : short,
              material: () => commitMaterial(repoPath!, hashes, range),
            });
          },
        },
        {
          label: 'Checkout this commit',
          run: sure(
            'Checkout commit',
            `Check out ${short} in detached HEAD mode? New commits will not belong to a branch until you create or check out one.`,
            'Checkout',
            () => checkout(hash),
          ),
        },
        '-',
        {
          label: 'Create branch here',
          run: async () => {
            const n = await askFlow(
              useRepo.getState().refs.local.map((b) => b.name),
              `commit ${short}`,
            );
            if (n) exec('branchAt', n, hash);
          },
        },
        selected.length > 1
          ? {
              label: `Cherry pick ${selected.length} commits`,
              run: sure(
                'Cherry-pick commits',
                `Cherry-pick ${selected.length} selected commits onto ${current}, oldest first?`,
                'Cherry-pick',
                () => exec('cherryPickMany', [...selected].reverse()),
              ),
            }
          : { label: 'Cherry pick commit', run: () => exec('cherryPick', hash) },
        {
          label: `Rebase ${current} onto this commit`,
          run: sure('Rebase', `Rebase ${current} onto ${short}?`, 'Rebase', () => exec('rebaseOnto', hash)),
        },
        '-',
        {
          label: 'Copy',
          sub: [
            {
              label: 'Copy commit sha',
              run: attempt(async () => {
                await navigator.clipboard.writeText(hash);
                toast(`Copied ${short}`);
              }),
            },
            {
              label: 'Copy link to this commit on remote: origin',
              run: () =>
                track('Preparing link…', async () => {
                  const base = webUrl(await api().remoteUrl(repoPath));
                  if (!base) throw new Error('Could not turn the origin remote into a web URL.');
                  await navigator.clipboard.writeText(commitLink(base, hash));
                  toast('Commit link copied');
                }),
            },
          ],
        },
        {
          label: 'Create',
          sub: [
            {
              label: 'Create tag here',
              run: async () => {
                const n = await askText('Create tag', 'Tag name');
                if (n) exec('createTag', n, hash);
              },
            },
            {
              label: 'Create annotated tag here',
              run: attempt(async () => {
                const n = await askText('Create annotated tag', 'Tag name');
                if (!n) return;
                const m = await askText('Tag message', 'Message');
                if (m) await exec('createAnnotatedTag', n, hash, m);
              }),
            },
            {
              label: 'Create worktree from this commit',
              run: attempt(async () => {
                const p = await askText('Create worktree', 'Absolute path of the new worktree folder');
                if (p) await exec('worktreeAdd', p, hash);
              }),
            },
            {
              label: selected.length > 1 ? `Create patch from ${selected.length} commits` : 'Create patch from commit',
              run: () =>
                track('Creating patch…', async () => {
                  const patches: string[] = await Promise.all(
                    (selected.length > 1 ? [...selected].reverse() : [hash]).map((commit) =>
                      api().formatPatch(repoPath, commit),
                    ),
                  );
                  if (patches.some((patch) => !patch.trim()))
                    throw new Error(
                      'Could not create a patch for every selected commit. Merge commits cannot be exported this way.',
                    );
                  const patch = patches.join('\n');
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(new Blob([patch], { type: 'text/plain' }));
                  a.download = `${short}.patch`;
                  a.click();
                  URL.revokeObjectURL(a.href);
                  toast(`Saved ${short}.patch`);
                }),
            },
          ],
        },
        '-',
        {
          label: `Reset ${current} to this commit`,
          danger: true,
          sub: [
            {
              label: 'Soft — keep all changes staged',
              run: sure('Soft reset', `Move ${current} to ${short}; changes stay staged.`, 'Reset', () =>
                exec('reset', hash, 'soft'),
              ),
            },
            {
              label: 'Mixed — keep changes unstaged',
              run: sure('Mixed reset', `Move ${current} to ${short}; changes stay in the working tree.`, 'Reset', () =>
                exec('reset', hash, 'mixed'),
              ),
            },
            {
              label: 'Hard — discard all changes',
              danger: true,
              run: sure(
                'Hard reset',
                `Move ${current} to ${short} and DISCARD all uncommitted changes. This cannot be undone.`,
                'Hard reset',
                () => exec('reset', hash, 'hard'),
                true,
              ),
            },
          ],
        },
        { label: 'Revert commit', danger: true, run: () => void revertCommit() },
        '-',
        ...bisectItems,
      ];

  const W = Math.min(390, window.innerWidth - 16);
  const left = Math.max(8, Math.min(x, window.innerWidth - W - 8));
  const shown: Item[] = operation
    ? items.map((it) => (it !== '-' && BUSY.test(it.label) ? { ...it, blocked: true } : it))
    : items;
  const top = Math.max(8, Math.min(y, window.innerHeight - Math.min(640, window.innerHeight - 16)));
  const row =
    'flex min-h-[36px] w-full cursor-pointer items-center justify-between gap-4 rounded-lg px-3 py-2 text-left text-sm leading-snug hover:bg-accent/15 focus-visible:bg-accent/20';
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, []);
  const navigateMenu = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const currentMenu = target.closest<HTMLElement>('[role="menu"]');
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (currentMenu && currentMenu !== menuRef.current) {
        const parentIndex = currentMenu.dataset.parentIndex;
        setOpen(null);
        if (parentIndex !== undefined)
          menuRef.current?.querySelector<HTMLButtonElement>(`[data-menu-index="${parentIndex}"]`)?.focus();
        return;
      }
      onClose();
      return;
    }
    if (event.key === 'ArrowLeft' && currentMenu && currentMenu !== menuRef.current) {
      event.preventDefault();
      const parentIndex = currentMenu.dataset.parentIndex;
      setOpen(null);
      if (parentIndex !== undefined)
        menuRef.current?.querySelector<HTMLButtonElement>(`[data-menu-index="${parentIndex}"]`)?.focus();
      return;
    }
    if (event.key === 'ArrowRight' && target.getAttribute('aria-haspopup') === 'true') {
      event.preventDefault();
      const index = target.dataset.menuIndex;
      if (index !== undefined) {
        setOpen(Number(index));
        requestAnimationFrame(() =>
          menuRef.current?.querySelector<HTMLElement>(`[data-parent-index="${index}"] [role="menuitem"]`)?.focus(),
        );
      }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !currentMenu) return;
    const items = [...currentMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].filter(
      (item) => item.closest('[role="menu"]') === currentMenu && !item.disabled && item.getClientRects().length > 0,
    );
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={stash ? `Actions for stash ${stash.message}` : 'Commit actions'}
      className="glass-context-menu fixed z-50 max-h-[min(640px,calc(100vh-16px))] overflow-y-auto rounded-xl p-1.5"
      style={{ left, top, width: W }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={navigateMenu}
      onScroll={() => openSub(null)}
    >
      <div className="pointer-events-none border-b border-surface/60 px-3 pb-2 pt-1">
        <div className="text-2xs font-semibold uppercase tracking-wider text-sub">
          {stash ? 'Stash actions' : refName ? 'Branch actions' : 'Commit actions'}
        </div>
        <div className="mt-0.5 truncate text-sm font-semibold text-text" title={stash?.message ?? refName ?? hash}>
          {stash?.message ?? refName ?? short}
        </div>
      </div>
      {shown.map((it, i) =>
        it === '-' ? (
          <div key={i} role="separator" className="my-1.5 border-t border-surface/70" />
        ) : (
          <div
            key={it.label}
            className="relative"
            onMouseEnter={(e) => openSub(it.sub ? i : null, e.currentTarget.querySelector('button'))}
          >
            <button
              role="menuitem"
              data-menu-index={i}
              aria-haspopup={!!it.sub}
              aria-expanded={it.sub ? open === i : undefined}
              className={`${row} ${it.danger ? 'text-danger' : ''} disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent`}
              disabled={it.blocked}
              title={it.blocked ? BUSY_HINT : it.label}
              onClick={(e) => {
                if (it.sub) {
                  const nextOpen = open === i ? null : i;
                  openSub(nextOpen, e.currentTarget);
                  if (nextOpen !== null)
                    requestAnimationFrame(() =>
                      document.querySelector<HTMLElement>(`[data-parent-index="${i}"] [role="menuitem"]`)?.focus(),
                    );
                } else {
                  onClose();
                  it.run?.();
                }
              }}
            >
              <span className="truncate">{it.label}</span>
              {it.sub && <ChevronRight size={14} aria-hidden />}
            </button>
            {it.sub &&
              open === i &&
              flyout &&
              createPortal(
                <div
                  role="menu"
                  aria-label={it.label}
                  data-parent-index={i}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft' || e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      openSub(null);
                      menuRef.current?.querySelector<HTMLElement>(`[data-menu-index="${i}"]`)?.focus();
                    } else navigateMenu(e);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  onMouseEnter={() => setOpen(i)}
                  className="glass-context-menu pop-in fixed z-[60] w-[280px] rounded-xl p-1.5 shadow-2xl"
                  style={{
                    top: Math.min(flyout.top, window.innerHeight - 44 * it.sub.length - 24),
                    left: flyout.left,
                  }}
                >
                  {it.sub.map(
                    (s) =>
                      s !== '-' && (
                        <button
                          key={s.label}
                          role="menuitem"
                          className={`${row} ${s.danger ? 'text-danger' : ''}`}
                          onClick={() => {
                            onClose();
                            s.run?.();
                          }}
                        >
                          {s.label}
                        </button>
                      ),
                  )}
                </div>,
                document.body,
              )}
          </div>
        ),
      )}
    </div>
  );
}
