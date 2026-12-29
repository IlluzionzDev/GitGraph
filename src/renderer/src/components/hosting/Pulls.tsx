import { useRepo } from '../../store/state'
import { NewPull } from './NewPull'
import { WithHost } from './parts'
import { PullList } from './PullList'
import { PullView } from './PullView'
import './hosting.css'

/** The pull requests of a repository. */
export default function Pulls() {
  const place = useRepo((r) => r.hosted.pull)
  const writing = useRepo((r) => r.hosted.newPull)
  return (
    <WithHost>
      {(host, projects) => {
        if (place) return <PullView key={`${host.key}${place.number}`} host={host} place={place} />
        if (writing) return <NewPull key={host.key} host={host} projects={projects} place={writing} />
        return <PullList host={host} projects={projects} />
      }}
    </WithHost>
  )
}
