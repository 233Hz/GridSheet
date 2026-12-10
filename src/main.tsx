import './styles/app.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installPerfObservers } from './core/perfLog'
import { loadAutosaved } from './persistence/autosave'
import { bootstrapEditor } from './store/editorStore'

installPerfObservers()
const loaded = await loadAutosaved()
bootstrapEditor(loaded)
document.getElementById('boot')?.remove()

const container = document.getElementById('root')
if (!container) throw new Error('缺少 #root 容器')
createRoot(container).render(<App />)
