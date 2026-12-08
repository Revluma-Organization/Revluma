import { Component, type ErrorInfo, type ReactNode } from "react";
import { captureBoundaryError } from "@/lib/monitoring/sentry";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  /** Where the failure happened, in developer terms. Null until caught. */
  detail: { componentStack: string; path: string } | null;
}

/**
 * Top-level catch-all.
 *
 * The previous version rendered `error.toString()` and nothing else, which
 * showed *what* threw but never *where*. "Cannot read properties of undefined
 * (reading 'replaceAll')" does not name a file, a component, or a prop — so
 * every occurrence cost a full search of the codebase, and the culprit was
 * routinely in a component nobody would have guessed from the message.
 *
 * React gives a component stack at the moment it catches. Keeping it (and the
 * route) turns that same report into something actionable: the failing
 * component's chain is printed under the message, and the address of the page
 * that produced it is kept so the state can be reproduced.
 *
 * The stack stays visible on purpose. This boundary is the honest last resort
 * for an authenticated merchant: a styled apology with no detail would hide a
 * defect the merchant needs us to fix.
 *
 * It no longer relies on the merchant to report it. `componentDidCatch` sends
 * the error, the component stack and the route to Sentry, so the three overview
 * outages of December 2025 would have arrived as tickets with a component name
 * attached instead of a customer saying the page went blank.
 */
export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, detail: null };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidMount() {
    window.addEventListener("popstate", this.handleRouteChange);
    window.addEventListener("hashchange", this.handleRouteChange);
  }

  componentWillUnmount() {
    window.removeEventListener("popstate", this.handleRouteChange);
    window.removeEventListener("hashchange", this.handleRouteChange);
  }

  handleRouteChange = () => {
    if (this.state.hasError) {
      this.setState({ hasError: false, error: null, detail: null });
    }
  };

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Uncaught error:", error, errorInfo);
    const componentStack = errorInfo.componentStack?.trim() || "(no component stack)";
    const path = window.location.pathname + window.location.search;
    this.setState({ detail: { componentStack, path } });
    // Never awaited: reporting must not hold up the recovery UI. The helper
    // resolves to nothing when no DSN is configured.
    void captureBoundaryError(error, componentStack, window.location.pathname);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          padding: "2rem",
          color: "white",
          background: "#111",
          fontFamily: "monospace",
          whiteSpace: "pre-wrap",
          position: "fixed",
          inset: 0,
          overflow: "auto",
          zIndex: 9999
        }}>
          <h2 style={{ color: "#ff6b6b", marginBottom: "1rem" }}>ERROR BOUNDARY</h2>
          <pre style={{ fontSize: "12px", lineHeight: "1.4" }}>
            {this.state.error?.toString()}
          </pre>
          {this.state.detail && (
            <>
              <h3 style={{ color: "#ffd166", margin: "1.25rem 0 0.5rem", fontSize: "13px" }}>
                At {this.state.detail.path}
              </h3>
              <h3 style={{ color: "#ffd166", margin: "0 0 0.5rem", fontSize: "13px" }}>
                Component stack
              </h3>
              <pre style={{ fontSize: "11px", lineHeight: "1.5", color: "#bbb" }}>
                {this.state.detail.componentStack}
              </pre>
            </>
          )}
          <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem" }}>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: "0.5rem 1rem",
                cursor: "pointer",
                background: "#333",
                color: "white",
                border: "1px solid #555",
                fontFamily: "monospace",
                fontSize: "13px"
              }}
            >
              Reload
            </button>
            <button
              onClick={() => window.history.back()}
              style={{
                padding: "0.5rem 1rem",
                cursor: "pointer",
                background: "#0d6efd",
                color: "white",
                border: "1px solid #0d6efd",
                fontFamily: "monospace",
                fontSize: "13px"
              }}
            >
              Go Back
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
