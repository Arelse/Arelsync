export function newId(prefix = 'v') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|3gp|3gpp|avi|mpg|mpeg)$/i
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif)$/i

// 'image' | 'video' | null (unsupported). Falls back to the file name because
// Android sometimes hands over files with an empty MIME type.
export function kindOf(file) {
  const t = (file.type || '').toLowerCase()
  if (t.startsWith('video/')) return 'video'
  if (t.startsWith('image/')) return 'image'
  if (VIDEO_EXT.test(file.name || '')) return 'video'
  if (IMAGE_EXT.test(file.name || '')) return 'image'
  return null
}

export function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return ''
  const s = Math.round(sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`
}

const MAX_THUMB = 360

function drawThumb(source, w, h) {
  const scale = Math.min(1, MAX_THUMB / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height)
  return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/jpeg', 0.72))
}

function imageThumb(url) {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = async () => {
      try { resolve({ thumb: await drawThumb(img, img.naturalWidth, img.naturalHeight), duration: null }) }
      catch { resolve({ thumb: null, duration: null }) }
    }
    img.onerror = () => resolve({ thumb: null, duration: null })
    img.src = url
  })
}

function videoThumb(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    let done = false
    const finish = async (ok) => {
      if (done) return
      done = true
      const duration = Number.isFinite(v.duration) ? v.duration : null
      let thumb = null
      if (ok && v.videoWidth) { try { thumb = await drawThumb(v, v.videoWidth, v.videoHeight) } catch { thumb = null } }
      v.removeAttribute('src')
      v.load()
      resolve({ thumb, duration })
    }
    v.onloadedmetadata = () => {
      try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2) } catch { finish(false) }
    }
    v.onseeked = () => finish(true)
    v.onerror = () => finish(false)
    v.src = url
  })
}

// Returns { thumb: Blob|null, duration: number|null }. Never throws and never
// hangs (15s cap) — a file the device can't decode just gets a placeholder.
export async function makeThumb(file, kind) {
  const url = URL.createObjectURL(file)
  try {
    const work = kind === 'video' ? videoThumb(url) : imageThumb(url)
    const timeout = new Promise(res => setTimeout(() => res({ thumb: null, duration: null }), 15000))
    return await Promise.race([work, timeout])
  } catch {
    return { thumb: null, duration: null }
  } finally {
    URL.revokeObjectURL(url)
  }
}
