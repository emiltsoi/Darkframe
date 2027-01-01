import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { installWebBridge } from './api/web-bridge'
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

// Web bridge (design doc §4.2): installed ONLY when Electron's preload has not
// already injected window.pictureBrowserAPI. In a regular browser this swaps in
// the fetch transport over the headless server and stamps data-runtime="web".
if (typeof window !== 'undefined' && window.pictureBrowserAPI === undefined) {
  installWebBridge()
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
