import { Component } from 'react'
import { logError } from '../lib/errorLog'

// If a screen crashes while drawing, React removes the whole app and the user is left with a blank
// white page. This catches that, reports it (Admin → Health), and shows a way out instead.
export default class ErrorBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error, info) {
    logError('crash', error, info?.componentStack ? String(info.componentStack).trim().split('\n').slice(0, 6).join(' <') : null)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div style={{
        minHeight: '100vh', background: '#111', color: '#fff', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center',
      }}>
        <div style={{ fontSize: 48, marginBottom: 16 }}>😕</div>
        <div style={{ fontSize: 20, fontWeight: 800, color: '#facc15', marginBottom: 8 }}>Something went wrong</div>
        <div style={{ fontSize: 14, color: '#888', lineHeight: 1.6, maxWidth: 300, marginBottom: 24 }}>
          This screen hit a problem. We've been told about it. Your rides, bookings and wallet are safe.
        </div>
        <button onClick={() => { window.location.href = '/' }} style={{
          padding: '12px 28px', background: '#facc15', color: '#111', border: 'none',
          borderRadius: 12, fontSize: 15, fontWeight: 700, cursor: 'pointer',
        }}>
          🔄 Reopen CarpoolKaro
        </button>
      </div>
    )
  }
}
