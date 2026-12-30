import { Component, type ErrorInfo, type ReactNode } from "react"

import { Button } from "@/components/ui/button"

interface ErrorBoundaryProps {
  children: ReactNode
  /** Short label describing the region that failed (e.g. "Emailer", "Reading pane"). */
  label?: string
  /** Optional reset callback invoked when the user clicks "Try again". */
  onReset?: () => void
  /** Changing this key resets a caught error automatically (e.g. active thread id). */
  resetKey?: string | number | null
}

interface ErrorBoundaryState {
  error: Error | null
}

/**
 * Reusable React error boundary so unexpected render failures show a
 * recoverable fallback instead of collapsing the window to a blank screen.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[error-boundary]", this.props.label ?? "app", error, info)
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.error !== null &&
      this.props.resetKey !== prevProps.resetKey
    ) {
      this.setState({ error: null })
    }
  }

  private handleReset = (): void => {
    this.setState({ error: null })
    this.props.onReset?.()
  }

  render(): ReactNode {
    if (this.state.error === null) return this.props.children
    const label = this.props.label ?? "this view"
    return (
      <div
        role="alert"
        className="flex h-full min-h-40 w-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-sm font-medium text-foreground">
          Something went wrong in {label}.
        </p>
        <p className="ui-selectable max-w-md text-xs text-muted-foreground">
          {this.state.error.message || "An unexpected error occurred."}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={this.handleReset}>
            Try again
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => window.location.reload()}
          >
            Reload window
          </Button>
        </div>
      </div>
    )
  }
}
