import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import { useState } from 'react'
import { useApp, type Toast } from '../../store/state'
import { dismissToast } from '../../store/ui'
import { IconButton } from '../bits'

const TOAST_ICON = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert }

function ToastCard({ toast }: { toast: Toast }) {
  const [open, setOpen] = useState(toast.kind === 'warning')
  const Icon = TOAST_ICON[toast.kind]
  return (
    <div className={`toast is-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      <Icon size={16} />
      <div className="toast-text">
        <span>{toast.title}</span>
        {toast.detail && (open ? <pre>{toast.detail}</pre> : <button type="button" className="text-button" onClick={() => setOpen(true)}>Show details</button>)}
      </div>
      {toast.action && <button type="button" className="text-button" onClick={() => { dismissToast(toast.id); toast.action!.run() }}>{toast.action.label}</button>}
      <IconButton label="Dismiss" onClick={() => dismissToast(toast.id)}><X size={13} /></IconButton>
    </div>
  )
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  return <div className="toasts">{toasts.map((toast) => <ToastCard key={toast.id} toast={toast} />)}</div>
}
