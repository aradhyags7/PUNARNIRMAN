interface ErrorBannerProps {
  title?: string;
  message: string;
}

export function ErrorBanner({ title = 'Execution stopped', message }: ErrorBannerProps) {
  return (
    <div className="state-box state-error" role="alert">
      <strong>{title}</strong>
      <p>{message}</p>
    </div>
  );
}
