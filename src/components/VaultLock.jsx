import React, { useEffect, useState } from 'react'
import { Icon } from './SafeIcons.jsx'
import * as L from '../utils/vaultLock.js'
import * as vdb from '../utils/vaultDb.js'

export const MIN_LEN = { pin: 4, password: 6, pattern: 4 }
export const LABEL = { pin: 'PIN', password: 'Password', pattern: 'Pattern' }

// Asks for confirmation twice, then erases everything in the Safe.
export async function eraseSafe() {
  if (!confirm('Erase the Safe?\n\nEverything inside it will be deleted forever. This cannot be undone.')) return false
  if (!confirm('Last chance: erase the Safe permanently?')) return false
  await vdb.wipeVault()
  L.clearLock()
  return true
}

function PatternPad({ value, onChange }) {
  const toggle = (i) => { if (!value.includes(i)) onChange([...value, i]) }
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
export function SecretEntry({ type, onSubmit, submitLabel, busy, minLen }) {
  const [text, setText] = useState('')
  const [pattern, setPattern] = useState([])
  const [show, setShow] = useState(false)
  const need = minLen ?? MIN_LEN[type]

  const secret = type === 'pattern' ? pattern.join('-') : text
  const count = type === 'pattern' ? pattern.length : text.length
  const ready = count >= need
  const submit = () => { if (ready && !busy) onSubmit(secret) }

  if (type === 'pattern') {
    return (
      <div className="vault-entry">
        <PatternPad value={pattern} onChange={setPattern} />
        <div className="vault-hint">{ready ? 'Ready.' : `Connect at least ${need} dots.`}</div>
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
        <div className="vault-hint">{ready ? '' : `At least ${need} digits.`}</div>
      </div>
    )
  }

  return (
    <form className="vault-entry" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <div className="vault-field">
        <input type={show ? 'text' : 'password'} value={text} autoFocus autoComplete="off"
          onChange={(e) => setText(e.target.value)} placeholder={`At least ${need} characters`} />
        <button type="button" className="vault-link" onClick={() => setShow(s => !s)}>{show ? 'Hide' : 'Show'}</button>
      </div>
      <div className="vault-row">
        <span className="vault-hint">{ready ? 'Ready.' : `${need - text.length} more to go.`}</span>
        <button type="submit" className="vault-btn" disabled={!ready || busy}>{submitLabel}</button>
      </div>
    </form>
  )
}

// New-Safe flow: choose method, enter, confirm, then optional recovery password.
export function Setup({ onDone, title = 'Set up your Safe' }) {
  const [step, setStep] = useState('type')
  const [type, setType] = useState(null)
  const [first, setFirst] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (step === 'type') {
    return (
      <div className="vault-card">
        <div className="vault-icon"><Icon name="lock" size={28} /></div>
        <h2>{title}</h2>
        <p className="vault-sub">Choose how you'll unlock it.</p>
        {['pattern', 'pin', 'password'].map(t => (
          <button key={t} type="button" className="vault-choice" onClick={() => { setType(t); setStep('create') }}>
            <strong>{LABEL[t]}</strong>
            <span>{t === 'pattern' ? 'Connect dots in an order' : t === 'pin' ? 'Digits only, keypad style' : 'Letters, numbers and symbols'}</span>
          </button>
        ))}
      </div>
    )
  }

  if (step === 'create') {
    return (
      <div className="vault-card">
        <h2>Create {LABEL[type]}</h2>
        <SecretEntry type={type} submitLabel="Next" onSubmit={(s) => { setFirst(s); setError(''); setStep('confirm') }} />
        <button type="button" className="vault-link" onClick={() => setStep('type')}>Back</button>
      </div>
    )
  }

  if (step === 'confirm') {
    const confirm = async (s) => {
      if (s !== first) { setError(`That doesn't match. Try the ${LABEL[type].toLowerCase()} again.`); setStep('create'); return }
      setBusy(true)
      await L.setLock(type, s)
      setBusy(false)
      setStep('recovery')
    }
    return (
      <div className="vault-card">
        <h2>Confirm {LABEL[type]}</h2>
        {error && <div className="vault-error">{error}</div>}
        <SecretEntry type={type} submitLabel="Create Safe" busy={busy} onSubmit={confirm} />
      </div>
    )
  }

  // Optional recovery password, used by "Forgot password?" on the lock screen.
  const saveRecovery = async (s) => { await L.setBackup(s); onDone() }
  return (
    <div className="vault-card">
      <h2>Recovery password</h2>
      <p className="vault-sub">Optional. If you forget your {LABEL[type].toLowerCase()}, this gets you back in. Write it down somewhere safe.</p>
      <SecretEntry type="password" submitLabel="Save" onSubmit={saveRecovery} />
      <button type="button" className="vault-link" onClick={onDone}>Skip for now</button>
    </div>
  )
}

function Unlock({ onUnlock, onForgot }) {
  const [error, setError] = useState('')
  const [wait, setWait] = useState(L.lockoutRemainingMs())
  const [busy, setBusy] = useState(false)
  const lockedType = L.getLockConfig()?.type

  useEffect(() => {
    const t = setInterval(() => setWait(L.lockoutRemainingMs()), 500)
    return () => clearInterval(t)
  }, [])

  const attempt = async (s) => {
    setBusy(true)
    const ok = await L.verifyLock(s)
    setBusy(false)
    if (ok) { L.clearFailures(); onUnlock(); return }
    const { count, until } = L.recordFailure()
    setWait(until ? until - Date.now() : 0)
    setError(until ? 'Too many wrong attempts. Wait before trying again.' : `Wrong ${LABEL[lockedType].toLowerCase()} (${count}/5).`)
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
      <button type="button" className="vault-link" onClick={onForgot}>Forgot password?</button>
    </div>
  )
}

// "Forgot password?" — recover with the recovery password, then choose a new primary.
function Recover({ onBack, onRecovered, onErased }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [wait, setWait] = useState(L.lockoutRemainingMs())

  useEffect(() => {
    const t = setInterval(() => setWait(L.lockoutRemainingMs()), 500)
    return () => clearInterval(t)
  }, [])

  const erase = async () => { if (await eraseSafe()) onErased() }

  if (!L.hasBackup()) {
    return (
      <div className="vault-card">
        <div className="vault-icon"><Icon name="lock" size={28} /></div>
        <h2>No recovery password</h2>
        <p className="vault-sub">You didn't set a recovery password, so the Safe can't be opened without the current one. You can erase it instead.</p>
        <button type="button" className="vault-link" onClick={onBack}>Back</button>
        <button type="button" className="vault-link danger" onClick={erase}>Erase the Safe</button>
      </div>
    )
  }

  if (wait > 0) {
    return (
      <div className="vault-card">
        <h2>Locked for a moment</h2>
        <p className="vault-sub">Try again in {Math.ceil(wait / 1000)}s.</p>
      </div>
    )
  }

  const attempt = async (s) => {
    setBusy(true)
    const ok = await L.verifyBackup(s)
    setBusy(false)
    if (ok) { L.clearFailures(); onRecovered(); return }
    const { until } = L.recordFailure()
    setWait(until ? until - Date.now() : 0)
    setError('That recovery password is not correct.')
  }

  return (
    <div className="vault-card">
      <h2>Recover your Safe</h2>
      <p className="vault-sub">Enter the recovery password you saved. You'll then choose a new password.</p>
      {error && <div className="vault-error">{error}</div>}
      <SecretEntry type="password" submitLabel="Recover" busy={busy} onSubmit={attempt} />
      <button type="button" className="vault-link" onClick={onBack}>Back</button>
      <button type="button" className="vault-link danger" onClick={erase}>Erase the Safe instead</button>
    </div>
  )
}

// Settings → Change password. Verifies the current password first.
export function ChangePassword({ onClose }) {
  const [verified, setVerified] = useState(false)
  const [error, setError] = useState('')
  const cfg = L.getLockConfig()
  if (!verified) {
    return (
      <div className="vault-card in-sheet">
        <h2>Confirm it's you</h2>
        <p className="vault-sub">Enter your current {LABEL[cfg.type].toLowerCase()} first.</p>
        {error && <div className="vault-error">{error}</div>}
        <SecretEntry type={cfg.type} submitLabel="Continue" onSubmit={async (s) => {
          if (await L.verifyLock(s)) setVerified(true)
          else setError(`That is not your current ${LABEL[cfg.type].toLowerCase()}.`)
        }} />
        <button type="button" className="vault-link" onClick={onClose}>Cancel</button>
      </div>
    )
  }
  return <Setup title="New password" onDone={onClose} />
}

// Settings → Recovery password. Verifies the current password, then sets or removes it.
export function RecoverySettings({ onClose }) {
  const [verified, setVerified] = useState(false)
  const [error, setError] = useState('')
  const cfg = L.getLockConfig()
  if (!verified) {
    return (
      <div className="vault-card in-sheet">
        <h2>Confirm it's you</h2>
        <p className="vault-sub">Enter your current {LABEL[cfg.type].toLowerCase()} first.</p>
        {error && <div className="vault-error">{error}</div>}
        <SecretEntry type={cfg.type} submitLabel="Continue" onSubmit={async (s) => {
          if (await L.verifyLock(s)) setVerified(true)
          else setError(`That is not your current ${LABEL[cfg.type].toLowerCase()}.`)
        }} />
        <button type="button" className="vault-link" onClick={onClose}>Cancel</button>
      </div>
    )
  }
  const save = async (s) => { await L.setBackup(s); onClose() }
  return (
    <div className="vault-card in-sheet">
      <h2>Recovery password</h2>
      <p className="vault-sub">{L.hasBackup() ? 'Replace your recovery password.' : 'Set a recovery password for "Forgot password?".'}</p>
      <SecretEntry type="password" submitLabel="Save" onSubmit={save} />
      {L.hasBackup() && <button type="button" className="vault-link danger" onClick={() => { L.clearBackup(); onClose() }}>Remove recovery password</button>}
      <button type="button" className="vault-link" onClick={onClose}>Cancel</button>
    </div>
  )
}

// Wraps the Safe. Locks itself the moment the app goes to the background.
export default function VaultGate({ children }) {
  const [state, setState] = useState(() => (L.hasLock() ? 'locked' : 'setup'))

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') setState(L.hasLock() ? 'locked' : 'setup') }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [])

  const screen = (node) => <div className="vault-screen">{node}</div>
  if (state === 'unlocked') return children
  if (state === 'setup') return screen(<Setup onDone={() => setState('unlocked')} />)
  if (state === 'reset') return screen(<Setup title="Choose a new password" onDone={() => setState('unlocked')} />)
  if (state === 'recover') return screen(
    <Recover onBack={() => setState('locked')} onRecovered={() => setState('reset')} onErased={() => setState('setup')} />
  )
  return screen(<Unlock onUnlock={() => setState('unlocked')} onForgot={() => setState('recover')} />)
}
