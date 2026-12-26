import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './ErrorBoundary'
import './styles.css'

// Platform hint for platform-conditional chrome (the Windows title bar
// overlay reserves caption-button space). Degrades to the default padding
// when userAgentData is unavailable.
const userAgentData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
const platform = userAgentData?.platform?.toLowerCase() ?? ''
document.documentElement.dataset.platform = platform.includes('win')
  ? 'windows'
  : platform.includes('mac')
    ? 'macos'
    : 'linux'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
