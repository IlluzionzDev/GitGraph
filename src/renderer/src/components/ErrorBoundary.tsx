import { Component, type ReactNode } from 'react'
import { closeTab } from '../store/tabs'

interface Props {
  /** The repository inside. Another one gets a fresh start. */
  scope: string
  children: ReactNode
}

interface State {
  scope: string
  error: Error | null
}

/** Keeps the tabs usable when something in one repository cannot be shown. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { scope: this.props.scope, error: null }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  static getDerivedStateFromProps({ scope }: Props, state: State): State | null {
    return scope === state.scope ? null : { scope, error: null }
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="empty">
        <p className="empty-title">Something went wrong while showing this repository</p>
        <p>{error.message}</p>
        <div className="button-row">
          <button type="button" className="button" onClick={() => this.setState({ error: null })}>Try again</button>
          <button type="button" className="button" onClick={() => closeTab(this.props.scope)}>Close tab</button>
        </div>
      </div>
    )
  }
}
