import { app } from '../../lib/api'
import { useApp } from '../../store/state'
import { ContextMenu } from './ContextMenu'
import { DialogForm } from './DialogForm'
import { Modal } from './Modal'
import { Palette } from './Palette'
import { PasswordPrompt } from './PasswordPrompt'
import { Reflog } from './Reflog'
import { SettingsDialog } from './SettingsDialog'
import { Shortcuts } from './Shortcuts'
import { Toasts } from './Toasts'

/** Everything that can appear on top of the app. */
export function Overlays() {
  const dialog = useApp((s) => s.dialog)
  const overlay = useApp((s) => s.overlay)
  const prompt = useApp((s) => s.prompts[0])
  const clone = useApp((s) => s.clone)
  return (
    <>
      {overlay === 'palette' && <Palette />}
      {overlay === 'settings' && <SettingsDialog />}
      {overlay === 'shortcuts' && <Shortcuts />}
      {overlay === 'reflog' && <Reflog />}
      {clone && (
        <Modal title="Cloning" onClose={() => {}}>
          <h2>Cloning</h2>
          <p className="modal-text clone-text">{clone.text}</p>
          <div className="modal-actions"><button type="button" className="button" onClick={() => void app.cancelClone()}>Cancel</button></div>
        </Modal>
      )}
      {dialog && <DialogForm key={dialog.id} spec={dialog.spec} resolve={dialog.resolve} />}
      {prompt && <PasswordPrompt key={prompt.id} request={prompt} />}
      <ContextMenu />
      <Toasts />
    </>
  )
}
