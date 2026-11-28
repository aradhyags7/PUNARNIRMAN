import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  description: string;
  badge?: ReactNode;
}

export function EmptyState({ title, description, badge }: EmptyStateProps) {
  return (
    <div className="state-box state-empty">
      <div className="state-empty-head">
        <strong>{title}</strong>
        {badge}
      </div>
      <p>{description}</p>
    </div>
  );
}
