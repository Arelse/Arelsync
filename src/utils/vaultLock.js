const KEY = 'arelse_vault_lock'
const BKEY = 'arelse_vault_backup'
const FAILS_KEY = 'arelse_vault_fails'
const ITERATIONS = 120000

const enc = new TextEncoder()
const toHex = (buf) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
const fromHex = (hex) => new Uint8Array((hex.match(/.{2}/g) || []).map(h => parseInt(h, 16)))

async function derive(secret, saltHex, iterations) {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Secure storage is unavailable on this device.')
  }
  const material = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(saltHex), iterations, hash: 'SHA-256' }, material, 256)
  return toHex(bits)
}

function same(a, b) {
  if (!a || !b || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key)) } catch { return null }
}

export function getLockConfig() { return readJson(KEY) }
export function hasLock() {
  const c = getLockConfig()
  return Boolean(c && c.hash && c.salt && c.type)
}

export async function setLock(type, secret) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)))
  const hash = await derive(secret, salt, ITERATIONS)
  localStorage.setItem(KEY, JSON.stringify({ type, salt, hash, iterations: ITERATIONS }))
  localStorage.removeItem(FAILS_KEY)
}

export async function verifyLock(secret) {
  const cfg = getLockConfig()
  if (!cfg) return false
  return same(await derive(secret, cfg.salt, cfg.iterations), cfg.hash)
}

export function hasBackup() {
  const c = readJson(BKEY)
  return Boolean(c && c.hash && c.salt)
}

export async function setBackup(secret) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)))
  const hash = await derive(secret, salt, ITERATIONS)
  localStorage.setItem(BKEY, JSON.stringify({ salt, hash, iterations: ITERATIONS }))
}

export async function verifyBackup(secret) {
  const cfg = readJson(BKEY)
  if (!cfg) return false
  return same(await derive(secret, cfg.salt, cfg.iterations), cfg.hash)
}

export function clearBackup() {
  localStorage.removeItem(BKEY)
}

export function clearLock() {
  localStorage.removeItem(KEY)
  localStorage.removeItem(BKEY)
  localStorage.removeItem(FAILS_KEY)
}

function readFails() {
  return readJson(FAILS_KEY) || { count: 0, until: 0 }
}
export function lockoutRemainingMs() {
  const f = readFails()
  return f.until ? Math.max(0, f.until - Date.now()) : 0
}
export function recordFailure() {
  const f = readFails()
  const count = (f.count || 0) + 1
  const until = count >= 5 ? Date.now() + Math.min(300000, 30000 * (count - 4)) : 0
  localStorage.setItem(FAILS_KEY, JSON.stringify({ count, until }))
  return { count, until }
}
export function clearFailures() {
  localStorage.removeItem(FAILS_KEY)
}
