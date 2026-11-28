export type ProvenanceKind =
  | 'source-derived'
  | 'estimated'
  | 'synthetic'
  | 'user-provided'
  | 'unavailable';

interface ProvenanceBadgeProps {
  kind: ProvenanceKind;
  label?: string;
}

const DEFAULT_LABELS: Record<ProvenanceKind, string> = {
  'source-derived': 'Source-derived',
  estimated: 'Estimated',
  synthetic: 'Synthetic',
  'user-provided': 'User-provided',
  unavailable: 'Unavailable',
};

export function ProvenanceBadge({ kind, label }: ProvenanceBadgeProps) {
  return (
    <span className={`badge badge-provenance badge-${kind}`}>
      <i className="badge-dot" aria-hidden="true" />
      {label ?? DEFAULT_LABELS[kind]}
    </span>
  );
}
