import { create } from 'zustand';
import { desktopApi } from '../platform/api';
import { useRepo } from '../store/repoStore';

export type BisectState = {
  bad: string | null;
  good: string[];
  skipped: string[];
  current: string;
  remaining: number | null;
  culprit: string | null;
};

/** The bisect in progress in the open repository (null = none). Reloaded whenever HEAD or refs change. */
export const useBisect = create<{
  repo: string | null;
  state: BisectState | null;
  load: (repo: string | null) => Promise<void>;
}>((set) => ({
  repo: null,
  state: null,
  load: async (repo) => {
    if (!repo) return set({ repo: null, state: null });
    const state: BisectState | null = await desktopApi()
      .bisectState(repo)
      .catch(() => null);
    if (useRepo.getState().repoPath === repo) set({ repo, state });
  },
}));

/** Run a bisect step through the repo store (progress, errors, refresh) and reload the bisect state. */
export async function bisect(action: 'start' | 'good' | 'bad' | 'skip' | 'reset', ...args: (string | null)[]) {
  const repo = useRepo.getState().repoPath;
  await useRepo.getState().exec('bisectAction', action, ...args);
  await useBisect.getState().load(repo);
}
