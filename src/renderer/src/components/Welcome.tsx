import { Download, FolderGit2, FolderOpen, FolderPlus, X } from 'lucide-react'
import { browseForRepo, cloneRepo, initRepo } from '../store/actions'
import { openRepo } from '../store/repos'
import { useApp } from '../store/state'
import { updateSettings } from '../store/ui'
import { IconButton, Kbd } from './bits'

/** The app's mark: a branch leaving and rejoining the main line. */
export function Logo({ size = 48 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" strokeWidth="4" strokeLinecap="round" aria-hidden="true">
      <path d="M14 8v32" stroke="var(--lane-0)" />
      <path d="M14 13h12q8 0 8 8v6q0 8-8 8H14" stroke="var(--lane-1)" />
      <circle cx="14" cy="13" r="5" fill="var(--bg)" stroke="var(--lane-0)" />
      <circle cx="34" cy="24" r="5" fill="var(--bg)" stroke="var(--lane-1)" />
      <circle cx="14" cy="35" r="5" fill="var(--bg)" stroke="var(--lane-0)" />
    </svg>
  )
}

export function Welcome() {
  const recent = useApp((s) => s.settings.recent)
  const gitMissing = useApp((s) => s.info !== null && s.info.gitVersion === null)
  return (
    <main className="welcome">
      <div className="welcome-inner">
        <div className="welcome-title">
          <Logo />
          <h1>GitGraph</h1>
        </div>
        {gitMissing && <p className="notice">Git was not found. Install Git, then restart GitGraph.</p>}
        <div className="welcome-actions">
          <button type="button" onClick={() => void browseForRepo()}><FolderOpen size={18} /> Open a repository <Kbd keys="mod+o" /></button>
          <button type="button" onClick={() => void cloneRepo()}><Download size={18} /> Clone a repository <Kbd keys="mod+shift+o" /></button>
          <button type="button" onClick={() => void initRepo()}><FolderPlus size={18} /> Start a new repository</button>
        </div>
        {recent.length > 0 ? (
          <section>
            <h2>Recent</h2>
            <ul className="recent">
              {recent.map((repo) => (
                <li key={repo.path}>
                  <button type="button" onClick={() => void openRepo(repo.path)}>
                    <FolderGit2 size={16} />
                    <span>{repo.name}</span>
                    <span className="muted ellipsis">{repo.path}</span>
                  </button>
                  <IconButton label={`Remove ${repo.name} from recent`} hint="Only takes it off this list. Your files stay where they are." onClick={() => updateSettings({ recent: recent.filter((r) => r.path !== repo.path) })}><X size={13} /></IconButton>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <p className="muted">You can also drag a folder onto this window.</p>
        )}
      </div>
    </main>
  )
}
