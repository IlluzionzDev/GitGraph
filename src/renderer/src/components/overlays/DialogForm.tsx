import { useState } from 'react'
import { app } from '../../lib/api'
import type { DialogSpec, Field, FieldValue } from '../../store/state'
import { Modal } from './Modal'

function FieldInput({ field, value, error, first, onChange }: { field: Field; value: FieldValue; error: string | null; first: boolean; onChange: (value: FieldValue) => void }) {
  const id = `field-${field.name}`
  if (field.type === 'checkbox') {
    return (
      <label className="check">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {field.label}
      </label>
    )
  }
  const shared = { id, 'data-autofocus': first || undefined, 'aria-invalid': error !== null, 'aria-describedby': `${id}-note`, spellCheck: false }
  return (
    <div className="field">
      <label htmlFor={id}>{field.label}</label>
      {field.type === 'textarea' ? (
        <textarea {...shared} rows={4} value={String(value)} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === 'select' ? (
        <select {...shared} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <span className="field-row">
          <input {...shared} value={String(value)} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />
          {field.type === 'directory' && (
            <button type="button" className="button" onClick={async () => { const picked = await app.pickDirectory(field.label); if (picked) onChange(picked) }}>Browse…</button>
          )}
        </span>
      )}
      <span id={`${id}-note`} className={`field-note ${error ? 'is-error' : ''}`}>{error ?? field.hint}</span>
    </div>
  )
}

/** Asks for some values, or only for a confirmation. */
export function DialogForm({ spec, resolve }: { spec: DialogSpec; resolve: (result: { action: string; values: Record<string, FieldValue> } | null) => void }) {
  const fields = spec.fields ?? []
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : '')])))
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const problems = Object.fromEntries(fields.map((f) => [f.name, f.validate?.(String(values[f.name] ?? ''), values) ?? null]))
  const primary = spec.actions.at(-1)!
  const submit = (action: string): void => {
    if (Object.values(problems).some(Boolean)) return setTouched(new Set(fields.map((f) => f.name)))
    resolve({ action, values })
  }
  return (
    <Modal title={spec.title} onClose={() => resolve(null)}>
      <form onSubmit={(event) => { event.preventDefault(); submit(primary.id) }} onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(primary.id) }}>
        <h2>{spec.title}</h2>
        {spec.body && <div className="modal-text">{spec.body}</div>}
        {fields.map((field, i) => (
          <FieldInput
            key={field.name}
            field={field}
            first={i === 0}
            value={values[field.name]!}
            error={touched.has(field.name) ? (problems[field.name] ?? null) : null}
            onChange={(value) => {
              setValues((old) => ({ ...old, [field.name]: value }))
              setTouched((old) => new Set([...old, field.name]))
            }}
          />
        ))}
        <div className="modal-actions">
          <button type="button" className="button" onClick={() => resolve(null)}>Cancel</button>
          {spec.actions.map((action) => (
            <button
              key={action.id}
              type={action === primary ? 'submit' : 'button'}
              data-autofocus={(fields.length === 0 && action === primary) || undefined}
              className={`button ${action.kind === 'primary' ? 'is-primary' : ''} ${action.kind === 'danger' ? 'is-danger' : ''}`}
              onClick={action === primary ? undefined : () => submit(action.id)}
            >
              {action.label}
            </button>
          ))}
        </div>
      </form>
    </Modal>
  )
}
