import React from 'react'
import { Link, useLocation } from 'react-router-dom'

// Exact icons from the two reference designs (Phosphor icon set, bundled via
// @phosphor-icons/web so they work offline). Inactive = regular weight,
// active = fill weight — the same swap the original designs do on desktop.
// The center button's icon is bold in Arellucent and regular in Arelystic;
// both are rendered and CSS shows the right one for the active skin.
// Note: both mockups' 4th slot was a duplicate "AI" tab pointing at the same
// Recognizer page as the center button; that slot links to Gallery here so
// Whole Gallery stays reachable on mobile.
const ITEMS = [
  { to: '/', label: 'Dash', icon: 'squares-four', match: (p) => p === '/' },
  { to: '/albums', label: 'Albums', icon: 'books', match: (p) => p.startsWith('/albums') },
  { to: '/recognizer', label: 'AI', icon: 'scan', match: (p) => p === '/recognizer', fab: true },
  { to: '/gallery', label: 'Gallery', icon: 'images', match: (p) => p === '/gallery' },
  { to: '/settings', label: 'Settings', icon: 'faders', match: (p) => p === '/settings' },
]

export default function MobileNav() {
  const { pathname } = useLocation()
  return (
    <nav className="mnav">
      <div className="mnav-bar">
        <ul className="mnav-list">
          {ITEMS.map(item => {
            const active = item.match(pathname)
            if (item.fab) {
              return (
                <li key={item.to} className="mnav-fab-li">
                  <Link to={item.to} className="mnav-fab" aria-label="AI Recognizer">
                    <i className="ph-bold ph-scan mnav-fab-bold" />
                    <i className="ph ph-scan mnav-fab-reg" />
                  </Link>
                </li>
              )
            }
            return (
              <li key={item.to}>
                <Link to={item.to} className={'mnav-item' + (active ? ' active' : '')}>
                  <i className={(active ? 'ph-fill' : 'ph') + ' ph-' + item.icon} />
                  <span>{item.label}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      </div>
    </nav>
  )
}
