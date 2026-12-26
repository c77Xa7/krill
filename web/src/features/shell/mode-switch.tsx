import { Monitor, Moon, Sun } from 'lucide-react'

import { Segmented } from '@/components/ui/segmented'
import { useTheme, type Mode } from '@/lib/theme'

const OPTIONS = [
  { value: 'dark', label: 'Dark', icon: <Moon aria-hidden="true" /> },
  { value: 'light', label: 'Light', icon: <Sun aria-hidden="true" /> },
  { value: 'system', label: 'System', icon: <Monitor aria-hidden="true" /> },
] as const

export function ModeSwitch() {
  const { mode, setMode } = useTheme()
  return (
    <Segmented<Mode> label="Colour mode" options={OPTIONS} value={mode} onChange={setMode} iconOnly fill />
  )
}
