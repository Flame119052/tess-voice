import { createRoot } from 'react-dom/client'
import { App } from './App.js'
import { connect } from './client.js'
import { FloatingRecorder } from './recorder.js'
import './styles.css'
import './screens.css'
import './recorder.css'

const root = createRoot(document.getElementById('root')!)
if (location.hash === '#recorder') {
  document.documentElement.classList.add('floating')
  root.render(<FloatingRecorder />)
} else {
  connect()
    .then(() => root.render(<App />))
    .catch((error: Error) => {
      root.render(
        <main className="startup-error">
          <h2>Tess Voice couldn’t start</h2>
          <p>{error.message}</p>
          <button className="pill" onClick={() => location.reload()}>
            Retry
          </button>
        </main>,
      )
    })
}
