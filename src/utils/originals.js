import { registerPlugin, Capacitor } from '@capacitor/core'

const OriginalMedia = registerPlugin('OriginalMedia')

export async function removeOriginals(files) {
  if (!Capacitor.isNativePlatform()) return { asked: 0, skipped: files.length }
  try {
    await OriginalMedia.requestAccess()
  } catch {
    return { asked: 0, skipped: files.length }
  }
  const { results } = await OriginalMedia.findOriginals({ files: files.map(f => ({ name: f.name, size: f.size })) })
  const uris = results.filter(r => r.uri).map(r => r.uri)
  if (!uris.length) return { asked: 0, skipped: files.length }
  await OriginalMedia.deleteOriginals({ uris })
  return { asked: uris.length, skipped: files.length - uris.length }
}
