import { Component, type ReactNode, useEffect, useState } from 'react';
import { buildCrashReport, type SanitizedCrashReport } from '../shared/lib/crash-report';
import { CrashReportModal } from '../shared/ui/crash-report-modal';

interface BoundaryState {
  report: SanitizedCrashReport | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { report: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { report: buildCrashReport({ error, context: 'render-boundary' }) };
  }

  componentDidCatch(): void {
    // Report is already captured in state for user-approved preview; never auto-transmit.
  }

  render() {
    if (this.state.report) {
      return (
        <>
          {this.props.children}
          <CrashReportModal report={this.state.report} onDismiss={() => this.setState({ report: null })} />
        </>
      );
    }
    return this.props.children;
  }
}

export function GlobalErrorMonitor() {
  const [report, setReport] = useState<SanitizedCrashReport | null>(null);

  useEffect(() => {
    const errorUtils = (globalThis as {
      ErrorUtils?: {
        getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined;
        setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
      };
    }).ErrorUtils;
    if (!errorUtils?.getGlobalHandler || !errorUtils?.setGlobalHandler) return;
    const previous = errorUtils.getGlobalHandler();
    const handler = (error: unknown, isFatal?: boolean) => {
      if (isFatal !== false) {
        setReport(buildCrashReport({ error, context: isFatal ? 'fatal-js' : 'global-js' }));
      }
      previous?.(error, isFatal);
    };
    errorUtils.setGlobalHandler(handler);
    return () => {
      if (previous) errorUtils.setGlobalHandler?.(previous);
    };
  }, []);

  return <CrashReportModal report={report} onDismiss={() => setReport(null)} />;
}
