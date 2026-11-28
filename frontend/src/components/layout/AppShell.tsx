import type { ReactNode } from 'react';
import type { Theme } from '../../hooks/useTheme';
import { TopBar } from './TopBar';
import { WorkspaceNav, type WorkspaceId } from './WorkspaceNav';

interface AppShellProps {
  activeWorkspace: WorkspaceId;
  onSelectWorkspace: (id: WorkspaceId) => void;
  apiUp: boolean;
  schemaVersion?: string;
  theme: Theme;
  onToggleTheme: () => void;
  children: ReactNode;
}

export function AppShell({
  activeWorkspace,
  onSelectWorkspace,
  apiUp,
  schemaVersion,
  theme,
  onToggleTheme,
  children,
}: AppShellProps) {
  return (
    <div className="app-shell">
      <TopBar
        apiUp={apiUp}
        schemaVersion={schemaVersion}
        theme={theme}
        onToggleTheme={onToggleTheme}
      />
      <WorkspaceNav active={activeWorkspace} onSelect={onSelectWorkspace} />
      <main
        className={`workspace-main ${
          activeWorkspace === 'spatial' ? 'is-immersive' : ''
        }`}
      >
        {children}
      </main>
      {activeWorkspace !== 'spatial' && (
        <footer className="app-footer">
          <span>PUNARNIRMAN V3.0</span>
          <span>REBUILD CITIES. PRESERVE COMMUNITIES.</span>
          <span>PLANNING PERIOD · 6 MONTHS</span>
        </footer>
      )}
    </div>
  );
}
