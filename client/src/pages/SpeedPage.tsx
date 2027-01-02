/**
 * Speed page for admins (owner-approved 2027-01-02, speed stage 1): the slowest clicks, requests and page opens seen
 * since the last release, with the 80 ms "feels instant" line marked. The numbers are kept in server memory only and
 * hold no names, phones or message text (server/speedTimings.ts).
 */
import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAgentPermissions } from "@/hooks/useAgentPermissions";

type Kind = "click" | "request" | "server" | "page";

const TABS: Array<{ kind: Kind; label: string; help: string }> = [
  { kind: "click", label: "Clicks", help: "From a click or key press until the screen showed the result, in staff browsers." },
  { kind: "request", label: "Requests (browser)", help: "How long staff browsers waited for each server request, including the trip over the internet." },
  { kind: "server", label: "Requests (server)", help: "How long the server itself spent on each request." },
  { kind: "page", label: "Page opens", help: "How long each page took to open in staff browsers." },
];

function ms(value: number) {
  return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value} ms`;
}

function since(timestamp: number) {
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
}

export default function SpeedPage() {
  const { isAdmin, loaded } = useAgentPermissions();
  const [kind, setKind] = useState<Kind>("click");
  const summary = trpc.speed.summary.useQuery(undefined, { enabled: isAdmin, refetchInterval: 30_000, staleTime: 10_000, trpc: { context: { batch: "background" } } });
  const target = summary.data?.targetMs ?? 80;
  const rows = useMemo(() => (summary.data?.rows ?? []).filter(row => row.kind === kind), [summary.data, kind]);
  const tab = TABS.find(item => item.kind === kind)!;

  if (!loaded) return <div className="p-8 text-sm text-gray-500">Loading…</div>;
  if (!isAdmin) return <div className="p-8 text-sm text-gray-700">The Speed page is for admins.</div>;

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-xl font-semibold text-gray-900">Speed</h1>
          <div className="text-xs text-gray-500">
            {summary.data ? `Since the last release or restart, ${since(summary.data.since)} ago. Slowest first.` : ""}
          </div>
        </div>
        <p className="mt-1 text-sm text-gray-600">
          Anything over <strong>{target} ms</strong> no longer feels instant and is marked in red. "Middle" is the typical time;
          "Slow end" is the time only 1 in 20 is slower than.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {TABS.map(item => (
            <button
              key={item.kind}
              type="button"
              onClick={() => setKind(item.kind)}
              className={`speed-tab rounded-md border px-3 py-1.5 text-sm ${item.kind === kind ? "border-gray-900 bg-gray-900 text-white" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-100"}`}
            >
              {item.label}
            </button>
          ))}
          <button type="button" onClick={() => void summary.refetch()} className="speed-refresh ml-auto rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100">
            Refresh
          </button>
        </div>
        <p className="mt-3 text-xs text-gray-500">{tab.help}</p>
        <div className="mt-3 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">What</th>
                <th className="px-3 py-2 text-right">Times</th>
                <th className="px-3 py-2 text-right">Middle</th>
                <th className="px-3 py-2 text-right">Slow end</th>
                <th className="px-3 py-2 text-right">Slowest</th>
                <th className="px-3 py-2 text-right">Over {target} ms</th>
              </tr>
            </thead>
            <tbody>
              {summary.isLoading && (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-gray-500">Loading…</td></tr>
              )}
              {!summary.isLoading && rows.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-gray-500">Nothing recorded yet. Numbers appear as staff use the app.</td></tr>
              )}
              {rows.map(row => (
                <tr key={`${row.kind}|${row.name}`} className="border-t border-gray-100">
                  <td className="px-3 py-2 font-mono text-xs text-gray-800">{row.name}</td>
                  <td className="px-3 py-2 text-right text-gray-700">{row.count}</td>
                  <td className={`px-3 py-2 text-right ${row.middleMs > target ? "font-semibold text-red-600" : "text-gray-700"}`}>{ms(row.middleMs)}</td>
                  <td className={`px-3 py-2 text-right ${row.slowMs > target ? "font-semibold text-red-600" : "text-gray-700"}`}>{ms(row.slowMs)}</td>
                  <td className="px-3 py-2 text-right text-gray-700">{ms(row.slowestMs)}</td>
                  <td className="px-3 py-2 text-right text-gray-700">{Math.round((row.overTarget / Math.max(1, row.count)) * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
