// A page loaded on demand (like React's lazy) that can also be fetched ahead of time with `.preload()`.
// Smooth boards (owner-approved 2026-12-20): once the page's code is in, React shows it straight away instead of
// flashing the full-screen loading spinner for a moment, because the loader hands the page back immediately.
import { lazy, type ComponentType } from "react";

type PageModule<T> = { default: T };

export function preloadableLazy<T extends ComponentType<any>>(load: () => Promise<PageModule<T>>) {
  let loaded: PageModule<T> | null = null;
  let pending: Promise<PageModule<T>> | null = null;
  const preload = (): Promise<PageModule<T>> => {
    if (loaded) return Promise.resolve(loaded);
    pending ??= load().then(
      (module) => { loaded = module; return module; },
      (error) => { pending = null; throw error; },
    );
    return pending;
  };
  // A "thenable" that answers at once: React's lazy reads it as already finished and does not show the fallback.
  const ready = (module: PageModule<T>) => ({ then: (resolve: (value: PageModule<T>) => unknown) => { resolve(module); } }) as unknown as Promise<PageModule<T>>;
  const Page = lazy(() => (loaded ? ready(loaded) : preload()));
  return Object.assign(Page, { preload, isLoaded: () => loaded !== null });
}
