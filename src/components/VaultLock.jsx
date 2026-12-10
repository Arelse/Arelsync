import React, { useEffect, useState } from 'react'
import { Icon } from './SafeIcons.jsx'
import { hasLock, setLock, verifyLock, lockoutRemainingMs, recordFailure, clearFailures, clearLock } from '../utils/vaultLock.js'
import { wipeVault } from '../utils/vaultDb.js'

export const MIN_LEN = { pin: 4, password: 6, pattern: 4 }
const LABEL = { pin: 'PIN', password: 'Password', pattern: 'Pattern' }

// 3x3 dot grid. Tap dots in order; a dot can only be used once.
function PatternPad({ value, onChange }) {
  const toggle = (i) => {
    if (value.includes(i)) return
    onChange([...value, i])
  }
  return (
    <div className="vault-pattern">
      {Array.from({ length: 9 }, (_, i) => {
        const order = value.indexOf(i)
        return (
          <button key={i} type="button" className={'vault-dot' + (order >= 0 ? ' on' : '')} onClick={() => toggle(i)}>
            {order >= 0 ? order + 1 : ''}
          </button>
        )
      })}
    </div>
  )
}

// Secret input for the chosen method. Returns the secret string via onSubmit.
function SecretEntry({ type, onSubmit, submitLabel, busy, initialValue = '' }) {
  const [text, setText] = useState(initialValue)
  const [pattern, setPattern] = useState([])
  const [show, setShow] = useState(false)

  const secret = type === 'pattern' ? pattern.join('-') : text
  const count = type === 'pattern' ? pattern.length : text.length
  const ready = count >= MIN_LEN[type]

  const submit = () => { if (ready && !busy) onSubmit(secret) }

  if (type === 'pattern') {
    return (
      <div className="vault-entry">
        <PatternPad value={pattern} onChange={setPattern} />
        <div className="vault-hint">{ready ? 'Ready.' : `Connect at least ${MIN_LEN.pattern} dots.`}</div>
        <div className="vault-row">
          <button type="button" className="vault-btn ghost" onClick={() => setPattern([])}>Clear</button>
          <button type="button" className="vault-btn" disabled={!ready || busy} onClick={submit}>{submitLabel}</button>
        </div>
      </div>
    )
  }

  if (type === 'pin') {
    const press = (d) => setText(t => (t.length < 12 ? t + d : t))
    return (
      <div className="vault-entry">
        <div className="vault-dots-display">{'•'.repeat(text.length) || <span className="vault-hint">Enter PIN</span>}</div>
        <div className="vault-keypad">
          {['1','2','3','4','5','6','7','8','9'].map(d => (
            <button key={d} type="button" className="vault-key" onClick={() => press(d)}>{d}</button>
          ))}
          <button type="button" className="vault-key" onClick={() => setText(t => t.slice(0, -1))} aria-label="Delete digit"><Icon name="backspace" /></button>
          <button type="button" className="vault-key" onClick={() => press('0')}>0</button>
          <button type="button" className="vault-key go" disabled={!ready || busy} onClick={submit}><Icon name="check" /></button>
        </div>
        <div className="vault-hint">{ready ? '' : `At least ${MIN_LEN.pin} digits.`}</div>
      </div>
    )
  }

  return (
    <form className="vault-entry" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <div className="vault-field">
        <input
          type={show ? 'text' : 'password'} value={text} autoFocus autoComplete="off"
          onChange={(e) => setText(e.target.value)} placeholder={`At least ${MIN_LEN.password} characters`}
        />
        <button type="button" className="vault-link" onClick={() => setShow(s => !s)}>{show ? 'Hide' : 'Show'}</button>
      </div>
      <div className="vault-row">
        <span className="vault-hint">{ready ? 'Ready.' : `${MIN_LEN.password - text.length} more to go.`}</span>
        <button type="submit" className="vault-btn" disabled={!ready || busy}>{submitLabel}</button>
      </div>
    </form>
  )
}

function Setup({ onDone }) {
  const [type, setType] = useState(null)
  const [first, setFirst] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (!type) {
    return (
      <div className="vault-card">
        <div className="vault-icon"><Icon name="lock" size={28} /></div>
        <h2>Set up your Safe</h2>
        <p className="vault-sub">Choose how you'll unlock it. You'll confirm it next.</p>
        {['pattern', 'pin', 'password'].map(t => (
          <button key={t} type="button" className="vault-choice" onClick={() => setType(t)}>
            <strong>{LABEL[t]}</strong>
            <span>{t === 'pattern' ? 'Connect dots in an order' : t === 'pin' ? 'Digits only, keypad style' : 'Letters, numbers and symbols'}</span>
          </button>
        ))}
      </div>
    )
  }

  if (first === null) {
    return (
      <div className="vault-card">
        <h2>Create {LABEL[type]}</h2>
        <SecretEntry type={type} submitLabel="Next" onSubmit={(s) => setFirst(s)} />
        <button type="button" className="vault-link" onClick={() => setType(null)}>Back</button>
      </div>
    )
  }

  const confirm = async (s) => {
    if (s !== first) { setError(`That doesn't match. Try the ${LABEL[type].toLowerCase()} again.`); setFirst(null); return }
    setBusy(true)
    await setLock(type, s)
    setBusy(false)
    onDone()
  }

  return (
    <div className="vault-card">
      <h2>Confirm {LABEL[type]}</h2>
      {error && <div className="vault-error">{error}</div>}
      <SecretEntry type={type} submitLabel="Create Safe" busy={busy} onSubmit={confirm} />
      <button type="button" className="vault-link" onClick={() => { setFirst(null); setError('') }}>Start over</button>
    </div>
  )
}

function Unlock({ onUnlock }) {
  const [error, setError] = useState('')
  const [wait, setWait] = useState(lockoutRemainingMs())
  const [busy, setBusy] = useState(false)
  const [erasing, setErasing] = useState(false)

  useEffect(() => {
    const t = setInterval(() => setWait(lockoutRemainingMs()), 500)
    return () => clearInterval(t)
  }, [])

  const cfg = JSON.parse(localStorage.getItem('arelse_vault_lock') || 'null')
  const lockedType = cfg?.type

  const attempt = async (s) => {
    setBusy(true)
    const ok = await verifyLock(s)
    setBusy(false)
    if (ok) { clearFailures(); onUnlock(); return }
    const { count, until } = recordFailure()
    setWait(until ? until - Date.now() : 0)
    setError(until ? 'Too many wrong attempts. Wait before trying again.' : `Wrong ${LABEL[lockedType].toLowerCase()} (${count}/5).`)
  }

  const erase = async () => {
    if (!confirm('Erase the Safe?\n\nEverything inside it, including every photo and video, will be deleted forever. This cannot be undone.')) return
    if (!confirm('Last chance: erase the Safe permanently?')) return
    setErasing(true)
    await wipeVault()
    clearLock()
    setErasing(false)
    onUnlock(true)
  }

  if (wait > 0) {
    return (
      <div className="vault-card">
        <div className="vault-icon"><Icon name="lock" size={28} /></div>
        <h2>Locked for a moment</h2>
        <p className="vault-sub">Try again in {Math.ceil(wait / 1000)}s.</p>
      </div>
    )
  }

  return (
    <div className="vault-card">
      <div className="vault-icon"><Icon name="lock" size={28} /></div>
      <h2>Safe is locked</h2>
      <p className="vault-sub">Enter your {LABEL[lockedType].toLowerCase()} to continue.</p>
      {error && <div className="vault-error">{error}</div>}
      <SecretEntry type={lockedType} submitLabel="Unlock" busy={busy} onSubmit={attempt} />
      <button type="button" className="vault-link danger" disabled={erasing} onClick={erase}>
        {erasing ? 'Erasing…' : 'Forgot it? Erase the Safe'}
      </button>
    </div>
  )
}

// Wraps the Safe. Shows setup, unlock, or the children. Locks itself the
// moment the app goes to the background.
export default function VaultGate({ children }) {
  const [state, setState] = useState(() => (hasLock() ? 'locked' : 'setup'))

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') setState(hasLock() ? 'locked' : 'setup') }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [])

  if (state === 'unlocked') return children
  if (state === 'setup') return <div className="vault-screen"><Setup onDone={() => setState('unlocked')} /></div>
  return <div className="vault-screen"><Unlock onUnlock={(erased) => setState(erased ? 'setup' : 'unlocked')} /></div>
}
