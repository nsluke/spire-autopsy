/**
 * Catches render errors so one bad run file or one detector bug shows a
 * recovery screen instead of an empty page. Used twice: around the whole app
 * (main.tsx) and around the routed view (App.tsx, keyed by route so moving to
 * another page clears the error).
 */
import { Component, type ReactNode } from 'react';
import CrashScreen from './CrashScreen';

interface Props {
  children: ReactNode;
}

interface State {
  error: unknown;
  failed: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: undefined, failed: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('Spire Autopsy render error', error);
  }

  render(): ReactNode {
    if (this.state.failed) return <CrashScreen error={this.state.error} while="rendering" />;
    return this.props.children;
  }
}
