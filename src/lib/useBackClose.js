import { useEffect, useRef } from 'react'

// Lets the phone's Back button (or swipe) close a panel instead of leaving the screen.
// Panels can be stacked: Back always closes the one opened last.
//   useBackClose(isOpen, () => setOpen(false))
const stack = []
let ignore = 0   // popstate events we caused ourselves
let seq = 0

function onPop() {
  if (ignore > 0) { ignore--; return }
  const top = stack.pop()
  if (top) top.close()
}

export function useBackClose(open, onClose) {
  const cb = useRef(onClose)
  cb.current = onClose
  useEffect(() => {
    if (!open) return
    const layer = { id: ++seq, close: () => cb.current?.() }
    if (stack.length === 0) { window.removeEventListener('popstate', onPop); window.addEventListener('popstate', onPop) }
    stack.push(layer)
    window.history.pushState({ ...(window.history.state || {}), ckLayer: layer.id }, '')
    return () => {
      const i = stack.indexOf(layer)
      if (i < 0) return            // closed by Back: history is already right
      stack.splice(i, 1)
      // Closed with a button: remove the entry we added, unless the app has moved on to another page.
      if (window.history.state?.ckLayer === layer.id) { ignore++; window.history.back() }
    }
  }, [open])
}
