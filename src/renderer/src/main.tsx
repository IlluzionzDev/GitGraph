import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { loadTheRest } from './components/onDemand'
import { warmUp } from './lib/highlight'
import { connect, start } from './store/events'
import './styles/app.css'

connect()
const started = start()
createRoot(document.getElementById('root')!).render(<App />)

// Get the parts that open later ready, once the first screen is there and nothing else is going on.
void started.then(() =>
  requestIdleCallback(() => {
    loadTheRest()
    warmUp()
  })
)
