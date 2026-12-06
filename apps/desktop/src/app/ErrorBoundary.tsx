import { Component, type ReactNode, useEffect, useState } from 'react';
import { buildCrashReport, type SanitizedCrashReport } from '../shared/lib/crash-report';
import { CrashReportDialog } from '../shared/ui/CrashReportDialog';

interface BoundaryState {
  report: SanitizedCrashReport | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { report: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { report: buildCrashReport({ error, context: 'desktop-render' }) };
  }

  componentDidCatch(): void {
    // User-approved preview only; never auto-transmitted.
  }

  render() {
    return (
      <>
        {this.props.children}
        <CrashReportDialog report={this.state.report} onDismiss={() => this.setState({ report: null })} />
      </>
    );
  }
}

export function GlobalErrorMonitor() {
  const [report, setReport] = useState<SanitizedCrashReport | null>(null);

  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      setReport(buildCrashReport({ error: event.error ?? event.message, context: 'window-error' }));
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      setReport(buildCrashReport({ error: event.reason, context: 'unhandled-rejection' }));
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  return <CrashReportDialog report={report} onDismiss={() => setReport(null)} />;
}
