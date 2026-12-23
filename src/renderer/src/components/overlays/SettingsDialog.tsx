import type { Settings } from '../../../../shared/types'
import { setApp, useApp } from '../../store/state'
import { updateSettings } from '../../store/ui'
import { Modal } from './Modal'

export function SettingsDialog() {
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const choice = <K extends keyof Settings>(key: K, label: string, options: [Settings[K] & (string | number), string][], hint?: string) => (
    <div className="setting">
      <label htmlFor={`set-${key}`}>{label}{hint && <span className="field-note">{hint}</span>}</label>
      <select
        id={`set-${key}`}
        value={String(settings[key])}
        onChange={(e) => updateSettings({ [key]: options.find(([v]) => String(v) === e.target.value)![0] } as Partial<Settings>)}
      >
        {options.map(([value, text]) => <option key={String(value)} value={String(value)}>{text}</option>)}
      </select>
    </div>
  )
  const toggle = (label: string, checked: boolean, onChange: (checked: boolean) => void) => (
    <label className="setting"><span>{label}</span><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /></label>
  )
  const columns = settings.graphColumns
  return (
    <Modal title="Settings" className="is-settings" onClose={() => setApp({ overlay: null })}>
      <h2 data-autofocus tabIndex={-1}>Settings</h2>
      <section>
        <h3>Appearance</h3>
        {choice('theme', 'Theme', [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match system']])}
        {toggle('Show relative dates', settings.relativeDates, (v) => updateSettings({ relativeDates: v }))}
        {toggle('Show author in graph', columns.author, (v) => updateSettings({ graphColumns: { ...columns, author: v } }))}
        {toggle('Show date in graph', columns.date, (v) => updateSettings({ graphColumns: { ...columns, date: v } }))}
        {toggle('Show SHA in graph', columns.sha, (v) => updateSettings({ graphColumns: { ...columns, sha: v } }))}
      </section>
      <section>
        <h3>Git</h3>
        {choice('pullMode', 'Pull button', [['ff-only', 'Fast-forward only'], ['merge', 'Merge'], ['rebase', 'Rebase']])}
        {choice('autoFetchMinutes', 'Fetch in the background', [[0, 'Never'], [1, 'Every minute'], [5, 'Every 5 minutes'], [15, 'Every 15 minutes'], [60, 'Every hour']], 'The only network use that you do not start yourself.')}
      </section>
      <section>
        <h3>Diffs and files</h3>
        {choice('diffFontSize', 'Font size', [10, 11, 12, 13, 14, 16, 18].map((n) => [n, `${n} px`]))}
        {choice('tabSize', 'Tab width', [2, 4, 8].map((n) => [n, String(n)]))}
        {toggle('Split view', settings.diffSplit, (v) => updateSettings({ diffSplit: v }))}
        {toggle('Show files as a tree', settings.fileTree, (v) => updateSettings({ fileTree: v }))}
        <div className="setting">
          <label htmlFor="set-editor">Editor command<span className="field-note">For example: code, subl, zed</span></label>
          <input id="set-editor" value={settings.editorCommand} spellCheck={false} onChange={(e) => updateSettings({ editorCommand: e.target.value })} />
        </div>
      </section>
      <p className="muted about">GitGraph {info?.version} with git {info?.gitVersion ?? 'not found'}</p>
    </Modal>
  )
}
