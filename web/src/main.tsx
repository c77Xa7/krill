import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import { startBackButton } from './lib/back'
import { startKeyboard } from './lib/keyboard'
import { startNativeSession } from './lib/native-session'
import { startDesktopSession } from './lib/desktop'
import { isDesktop, isNative } from './lib/platform'
import { startMotion } from './lib/motion'
import { startTheme } from './lib/theme'
import './index.css'

startTheme()
startMotion()
startKeyboard()
if (isNative()) startBackButton()

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

// The app shells load the device token from secure storage before the first render.
const shell = isNative() ? startNativeSession() : isDesktop() ? startDesktopSession() : Promise.resolve()
void shell
  .catch(() => undefined)
  .then(() =>
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
