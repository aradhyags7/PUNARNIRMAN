import type { Theme } from '../../hooks/useTheme';

interface TopBarProps {
  apiUp: boolean;
  schemaVersion?: string;
  theme: Theme;
  onToggleTheme: () => void;
}

export function TopBar({ apiUp, schemaVersion, theme, onToggleTheme }: TopBarProps) {
  return (
    <header className="topbar">
      <a className="brand" href="/">
        <span className="brand-mark" aria-hidden="true">
          P
        </span>
        <span className="brand-text">
          <strong>PUNARNIRMAN</strong>
          <small>REDEVELOPMENT INTELLIGENCE · V3.0</small>
        </span>
      </a>

      <div className="topbar-meta">
        <div className="study-pill">
          <span>STUDY AREA</span>
          <strong>Dharavi, Mumbai</strong>
        </div>

        <div className="connection-pill" role="status">
          <i className={`status-dot ${apiUp ? 'is-up' : ''}`} aria-hidden="true" />
          <span>{apiUp ? 'API CONNECTED' : 'API UNAVAILABLE'}</span>
          <code>SCHEMA {schemaVersion ?? '—'}</code>
        </div>

        <button
          type="button"
          className="theme-toggle"
          onClick={onToggleTheme}
          aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
        >
          {theme === 'light' ? 'Dark theme' : 'Light theme'}
        </button>
      </div>
    </header>
  );
}
