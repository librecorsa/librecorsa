/**
 * One choice of the player's, kept in the browser under its own key, apart from player-settings.ts: for what only some
 * maps have. The frame loop may read it on every frame, so what is saved is read once
 */
export interface SavedChoice<T extends string> {
  get(): T;
  save(next: T): void;
  subscribe(heard: () => void): () => void;
}

/** `parse` makes anything a valid choice (null: nothing was saved) */
export function savedChoice<T extends string>(storageKey: string, parse: (raw: unknown) => T): SavedChoice<T> {
  let now: T | null = null;
  const listeners = new Set<() => void>();
  const load = (): T => {
    try {
      return parse(localStorage.getItem(storageKey));
    } catch {
      return parse(null);
    }
  };
  return {
    get: () => (now ??= load()),
    save(next) {
      now = next;
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        // Storage unavailable: the choice lasts for this session only
      }
      for (const heard of listeners) heard();
    },
    subscribe(heard) {
      listeners.add(heard);
      return () => {
        listeners.delete(heard);
      };
    },
  };
}
