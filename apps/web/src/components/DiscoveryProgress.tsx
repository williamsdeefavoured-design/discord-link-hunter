import type { SearchJobProgress } from '@discord-link-hunter/core';

export function DiscoveryProgress({ progress }: { progress: SearchJobProgress }) {
  const metrics = [
    ['Queries planned', progress.queriesPlanned], ['Attempted', progress.queriesAttempted ?? progress.queriesExecuted],
    ['Successful', progress.queriesSuccessful], ['Failed', progress.queriesFailed],
    ['Provider requests', progress.providerRequests], ['Index hits', progress.sourceHits],
    ['Pages inspected', progress.pagesInspected], ['Unique invites', progress.uniqueInvites],
    ['Invites checked', progress.invitesChecked], ['Verified guilds', progress.verifiedServers],
    ['Qualifying guilds', progress.qualifiedCommunities],
  ] as const;
  return <div className="space-y-2">
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-800 pt-3 sm:grid-cols-4 lg:grid-cols-6">
      {metrics.map(([label, value]) => <div key={label}>
        <dt className="text-xs text-slate-400">{label}</dt>
        <dd className="font-mono text-sm text-cyan-200">{value ?? '—'}</dd>
      </div>)}
    </dl>
    {progress.stopReason && <p className="text-xs text-slate-300">{progress.stopReason}</p>}
    {progress.budgets && <details className="text-xs text-slate-400">
      <summary className="cursor-pointer">Search limits</summary>
      <p className="mt-1">Up to {progress.budgets.queries} queries, {progress.budgets.providerRequests} provider requests,
        {' '}{progress.budgets.pages} public pages, {progress.budgets.invites} invite checks and {progress.budgets.seconds} seconds.</p>
    </details>}
    {Object.keys(progress.providerUsage ?? {}).length > 0 && <details className="text-xs text-slate-400">
      <summary className="cursor-pointer">Provider usage</summary>
      <ul>{Object.entries(progress.providerUsage!).map(([name, usage]) =>
        <li key={name}>{name} · {usage.requests} requests · {usage.failures} failed · up to {usage.estimatedCredits} estimated credits</li>)}</ul>
    </details>}
    {Object.keys(progress.pageOutcomes ?? {}).length > 0 && <details className="text-xs text-slate-400">
      <summary className="cursor-pointer">Page inspection outcomes</summary>
      <ul>{Object.entries(progress.pageOutcomes!).map(([reason, count]) => <li key={reason}>{reason} · {count}</li>)}</ul>
    </details>}
  </div>;
}
