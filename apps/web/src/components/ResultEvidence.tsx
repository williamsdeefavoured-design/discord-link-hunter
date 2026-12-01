import type { RankedInviteResult } from '@discord-link-hunter/core';

export function ResultEvidence({ result }: { result: RankedInviteResult }) {
  const reasons = result.matchReasons ?? result.scoreBreakdown.explanations;
  return <details className="mt-2 text-xs text-slate-300">
    <summary className="cursor-pointer text-cyan-300">{result.matchReasons ? 'Why this qualified' : 'Recorded evidence'}</summary>
    <ul className="my-2 list-disc space-y-1 pl-4">{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    {result.countryEvidence?.supportingEvidence && <p className="mb-1">{result.countryEvidence.supportingEvidence}</p>}
    <ul className="space-y-1">{result.sources.map((s, i) => s.sourceUrl && /^https?:\/\//i.test(s.sourceUrl) &&
      <li key={i} className="break-words">
        <a href={s.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-sky-300 underline">
          {s.sourcePlatformName ?? s.sourceDomain ?? 'Original source'}</a>
        {s.evidenceMethod && (s.evidenceMethod === 'public_page' ? ' · Inspected page' : ' · Search index')}
        {s.contextSnippet && <p className="break-all text-slate-400">{s.contextSnippet}</p>}
      </li>)}</ul>
  </details>;
}

export function MobileResult({ result, simulated }: { result: RankedInviteResult; simulated: boolean }) {
  const { invite, countryEvidence } = result;
  return <article className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/40 p-4">
    <div className="flex items-start justify-between gap-3">
      <h3 className="break-words font-semibold text-white">{invite.community?.name ?? invite.code}</h3>
      <span className="shrink-0 text-xs text-slate-400">Score {result.score}</span>
    </div>
    <p className="my-1 text-sm text-slate-300">{invite.community?.approximateMemberCount?.toLocaleString() ?? 'Unknown'} members
      {' · '}{result.detectedLanguage.toUpperCase()}{countryEvidence?.countryName && ' · ' + countryEvidence.countryName}</p>
    <p className="text-xs text-slate-400">{simulated && 'Simulated · '}{invite.status} · {new Date(invite.lastVerifiedAt).toLocaleDateString()}</p>
    <ResultEvidence result={result} />
    {invite.status === 'valid' && <a href={invite.canonicalUrl} target="_blank" rel="noopener noreferrer"
      className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-cyan-300">Open Discord invite</a>}
  </article>;
}
