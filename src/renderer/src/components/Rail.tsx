import { CirclePlay, Code, GitPullRequest } from 'lucide-react'
import type { ReactNode } from 'react'
import { commandKeys } from '../store/commands'
import { showSection } from '../store/hosting'
import { useRepo, useRepoPath, type Section } from '../store/state'
import { tip } from './Tooltip'

const SECTIONS: { id: Section; label: string; name: string; hint: string; icon: ReactNode }[] = [
  { id: 'code', label: 'Code', name: 'Code', hint: 'The graph, your changes and everything else in this repository.', icon: <Code size={18} /> },
  { id: 'pulls', label: 'PRs', name: 'Pull requests', hint: 'Read, review and merge the pull requests of this project.', icon: <GitPullRequest size={18} /> },
  { id: 'pipelines', label: 'Pipelines', name: 'Pipelines', hint: 'See what is running, what failed and why.', icon: <CirclePlay size={18} /> }
]

/** Switches between the parts of a repository. */
export function Rail() {
  const path = useRepoPath()
  const section = useRepo((r) => r.section)
  return (
    <nav className="rail" aria-label="Parts of this repository">
      {SECTIONS.map(({ id, label, name, hint, icon }) => (
        <button
          key={id}
          type="button"
          className={section === id ? 'is-active' : ''}
          aria-label={name}
          aria-current={section === id ? 'page' : undefined}
          {...tip(name, { text: hint, keys: commandKeys(`section.${id}`), beside: true })}
          onClick={() => showSection(path, id)}
        >
          {icon}
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}
