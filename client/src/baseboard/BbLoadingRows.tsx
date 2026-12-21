// Smooth pages (owner-approved 2026-12-21): while a page's list loads for the very first time, the soft grey shape of a few
// rows (the same look as the boards' card outlines) instead of a "Loading…" line, so nothing jumps when the data arrives.
// Screen readers still hear the same "Loading…" words. Pages with saved data (savedPages.ts) skip this entirely.
export function BbLoadingRows({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <div className="bb-loadrows" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <div className="bb-loadrow" key={index} aria-hidden="true"><i /><i /><i /></div>
      ))}
    </div>
  );
}
