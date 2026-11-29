import type { ReactNode } from 'react';

export type VerificationStatus = 'verified' | 'not-verified' | 'unavailable';

interface VerificationGateProps {
  status: VerificationStatus;
  title?: string;
  message?: string;
  children?: ReactNode;
}

const STATUS_META: Record<VerificationStatus, { label: string; defaultMsg: string }> = {
  verified: {
    label: 'VERIFIED',
    defaultMsg: 'Independent verification accepted.',
  },
  'not-verified': {
    label: 'NOT VERIFIED',
    defaultMsg: 'Verification failed or rejected. Results cannot be treated as valid.',
  },
  unavailable: {
    label: 'VERIFICATION UNAVAILABLE',
    defaultMsg: 'Awaiting independent verification report from backend.',
  },
};

export function VerificationGate({
  status,
  title,
  message,
  children,
}: VerificationGateProps) {
  const meta = STATUS_META[status];
  return (
    <div className={`verification-gate verification-${status}`}>
      <div className="verification-header">
        <span className="verification-pill">{meta.label}</span>
        {title && <strong>{title}</strong>}
      </div>
      <p className="verification-msg">{message ?? meta.defaultMsg}</p>
      {status === 'verified' && children ? (
        <div className="verification-body">{children}</div>
      ) : null}
    </div>
  );
}
