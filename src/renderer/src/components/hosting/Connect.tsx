import { useState, type FormEvent } from 'react'
import { errorInfo } from '../../lib/api'
import { openLink, signIn } from '../../store/actions'
import { forgetHosted } from '../../store/hosting'

const NEW_TOKEN = 'https://github.com/settings/tokens/new?scopes=repo,read:org&description=GitGraph'

/** Asks for a token. */
export function TokenForm() {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (!token.trim() || busy) return
    setBusy(true)
    setError(null)
    signIn(token)
      .catch((problem: unknown) => setError(errorInfo(problem).message))
      .finally(() => setBusy(false))
  }
  return (
    <form className="token-form" onSubmit={submit}>
      <label htmlFor="github-token">Personal access token</label>
      <span className="field-row">
        <input id="github-token" type="password" autoComplete="off" spellCheck={false} value={token} aria-describedby="github-token-note" onChange={(event) => setToken(event.target.value)} />
        <button type="submit" className="button is-primary" disabled={busy || !token.trim()}>{busy ? 'Checking' : 'Connect'}</button>
      </span>
      <span id="github-token-note" className={`field-note ${error ? 'is-error' : ''}`}>{error ?? 'Kept on this computer, encrypted by your system.'}</span>
      <button type="button" className="text-button" onClick={() => openLink(NEW_TOKEN)}>Create a token on GitHub</button>
    </form>
  )
}

/** Shown when nobody is signed in. */
export function Connect({ message }: { message: string }) {
  return (
    <div className="scroll connect">
      <div className="connect-inner">
        <h2>Connect to GitHub</h2>
        <p className="muted">{message}. GitGraph talks to GitHub directly, and only when you use its pull requests or pipelines.</p>
        <section>
          <h3>With the GitHub command line tool</h3>
          <p>If you have <code>gh</code>, sign in with it once. GitGraph then uses the same login.</p>
          <span className="field-row">
            <code className="connect-command">gh auth login</code>
            <button type="button" className="button" onClick={forgetHosted}>Check again</button>
          </span>
        </section>
        <section>
          <h3>With a token</h3>
          <TokenForm />
        </section>
      </div>
    </div>
  )
}
