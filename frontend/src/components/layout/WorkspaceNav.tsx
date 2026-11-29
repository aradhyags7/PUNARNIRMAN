export type WorkspaceId =
  | 'overview'
  | 'spatial'
  | 'phasing'
  | 'finance'
  | 'social'
  | 'compare';

export interface WorkspaceTab {
  id: WorkspaceId;
  code: string;
  label: string;
}

export const WORKSPACE_TABS: WorkspaceTab[] = [
  { id: 'overview', code: '01', label: 'Overview' },
  { id: 'spatial', code: '02', label: 'Spatial Planning' },
  { id: 'phasing', code: '03', label: 'Redevelopment Phasing' },
  { id: 'finance', code: '04', label: 'Financial Feasibility' },
  { id: 'social', code: '05', label: 'Social & Infrastructure Impact' },
  { id: 'compare', code: '06', label: 'Scenario Comparison' },
];

interface WorkspaceNavProps {
  active: WorkspaceId;
  onSelect: (id: WorkspaceId) => void;
}

export function WorkspaceNav({ active, onSelect }: WorkspaceNavProps) {
  return (
    <nav className="workspace-nav" aria-label="Planning workspaces">
      {WORKSPACE_TABS.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            className={`workspace-tab ${isActive ? 'is-active' : ''}`}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelect(tab.id)}
          >
            <span className="tab-code">{tab.code}</span>
            <span className="tab-label">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
