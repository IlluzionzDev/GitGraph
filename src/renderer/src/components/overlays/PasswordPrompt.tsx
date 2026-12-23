import { useState } from 'react'
import { app } from '../../lib/api'
import { setApp } from '../../store/state'
import { Modal } from './Modal'

/** Passes a question from git or ssh on to the user. */
export function PasswordPrompt({ request }: { request: { id: number; text: string; secret: boolean } }) {
  const [value, setValue] = useState('')
  const answer = (text: string | null): void => {
    setApp((s) => ({ prompts: s.prompts.filter((p) => p.id !== request.id) }))
    void app.answerPrompt(request.id, text)
  }
  return (
    <Modal title="Git needs your input" onClose={() => answer(null)}>
      <form onSubmit={(event) => { event.preventDefault(); answer(value) }}>
        <h2>Git needs your input</h2>
        <p className="modal-text prompt-text">{request.text}</p>
        <div className="field">
          <input data-autofocus type={request.secret ? 'password' : 'text'} value={value} aria-label={request.text} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
          <span className="field-note">Passed straight to git. GitGraph does not save it.</span>
        </div>
        <div className="modal-actions">
          <button type="button" className="button" onClick={() => answer(null)}>Cancel</button>
          <button type="submit" className="button is-primary">Continue</button>
        </div>
      </form>
    </Modal>
  )
}
