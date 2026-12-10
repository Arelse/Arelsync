import React, { useEffect, useMemo, useState } from 'react'
import VaultGate from '../components/VaultLock.jsx'
import { Icon } from '../components/SafeIcons.jsx'
import * as vdb from '../utils/vaultDb.js'
import { newId, kindOf, makeThumb, formatDuration } from '../utils/vaultMedia.js'

// Three albums always exist. They're filters, not folders: "Videos" shows
// every video, "Pictures" every photo, "All" everything. They can be
// renamed but never deleted.
const SYSTEM_ALBUMS = [
  { id: 'all', name: 'All', system: true },
  { id: 'videos', name: 'Videos', system: true },
  { id: 'pictures', name: 'Pictures', system: true },
]
const RESTORE = '__restore__'

function inAlbum(item, albumId) {
  if (item.deletedAt) return false
  if (albumId === 'all') return true
  if (albumId === 'videos') return item.kind === 'video'
  if (albumId === 'pictures') return item.kind === 'image'
  return (item.albumIds || []).includes(albumId)
}

// Loads a stored thumbnail blob as an object URL and frees it on unmount.
function Thumb({ blob, kind, duration }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!blob) return
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])
  return (
    <div className="safe-thumb">
      {url ? <img src={url} alt="" /> : <div className="safe-thumb-empty"><Icon name={kind === 'video' ? 'play' : 'image'} size={26} /></div>}
      {kind === 'video' && (
        <span className="safe-badge-video"><Icon name="play" size={10} filled />{duration ? formatDuration(duration) : ''}</span>
      )}
    </div>
  )
}

function Viewer({ item, onClose, onTrash }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let u = null
    vdb.getFile(item.id).then(blob => {
      if (blob) { u = URL.createObjectURL(blob); setUrl(u) }
    })
    return () => { if (u) URL.revokeObjectURL(u) }
  }, [item.id])
  return (
    <div className="safe-viewer">
      <div className="safe-viewer-top">
        <span className="safe-viewer-name">{item.name}</span>
        <div>
          <button className="safe-icon-btn" onClick={() => onTrash(item)} aria-label="Move to restore"><Icon name="trash" /></button>
          <button className="safe-icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
      </div>
      <div className="safe-viewer-body">
        {!url && <span className="safe-hint">Opening…</span>}
        {url && item.kind === 'image' && <img src={url} alt="" />}
        {url && item.kind === 'video' && <video src={url} controls playsInline autoPlay />}
      </div>
    </div>
  )
}

function NameModal({ title, initial = '', confirmLabel, onCancel, onSubmit }) {
  const [name, setName] = useState(initial)
  const submit = (e) => {
    e.preventDefault()
    const n = name.trim()
    if (n) onSubmit(n.slice(0, 40))
  }
  return (
    <div className="safe-overlay" onClick={onCancel}>
      <form className="safe-modal" onClick={e => e.stopPropagation()} onSubmit={submit}>
        <h3>{title}</h3>
        <input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder="Album name" />
        <div className="safe-row">
          <button type="button" className="safe-btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="safe-btn" disabled={!name.trim()}>{confirmLabel}</button>
        </div>
      </form>
    </div>
  )
}

function SafeHome() {
  const [albums, setAlbums] = useState(SYSTEM_ALBUMS)
  const [items, setItems] = useState([])
  const [view, setView] = useState('all')
  const [viewing, setViewing] = useState(null)
  const [modal, setModal] = useState(null) // { mode:'create' } | { mode:'rename', album }
  const [menuFor, setMenuFor] = useState(null)
  const [busy, setBusy] = useState('')
  const [ready, setReady] = useState(false)
  const [picked, setPicked] = useState(new Set())

  // Load everything once the Safe is unlocked.
  useEffect(() => {
    (async () => {
      const [savedAlbums, all] = await Promise.all([vdb.getMeta('albums', null), vdb.listItems()])
      if (savedAlbums) setAlbums(savedAlbums)
      setItems(all)
      setReady(true)
    })()
  }, [])

  useEffect(() => setPicked(new Set()), [view])

  const saveAlbums = async (next) => {
    setAlbums(next)
    await vdb.setMeta('albums', next)
  }

  const refresh = async () => setItems(await vdb.listItems())

  const counts = useMemo(() => {
    const map = {}
    for (const a of albums) map[a.id] = items.filter(i => inAlbum(i, a.id)).length
    map[RESTORE] = items.filter(i => i.deletedAt).length
    return map
  }, [albums, items])

  const shown = useMemo(() => {
    if (view === RESTORE) return items.filter(i => i.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt)
    return items.filter(i => inAlbum(i, view)).sort((a, b) => b.createdAt - a.createdAt)
  }, [items, view])

  const activeAlbum = albums.find(a => a.id === view)

  // ---- Albums ----
  const createAlbumNamed = async (name) => {
    const album = { id: newId('alb'), name, system: false }
    await saveAlbums([...albums, album])
    setModal(null)
    setView(album.id)
  }
  const renameAlbum = async (album, name) => {
    await saveAlbums(albums.map(a => a.id === album.id ? { ...a, name } : a))
    setModal(null)
  }
  const deleteAlbum = async (album) => {
    if (!confirm(`Delete the album "${album.name}"?\n\nThe photos and videos inside are NOT deleted. They stay in All, Videos or Pictures.`)) return
    await saveAlbums(albums.filter(a => a.id !== album.id))
    const touched = items.filter(i => (i.albumIds || []).includes(album.id))
    if (touched.length) {
      await vdb.patchItems(touched.map(i => i.id), r => ({ ...r, albumIds: (r.albumIds || []).filter(x => x !== album.id) }))
      await refresh()
    }
    setMenuFor(null)
    if (view === album.id) setView('all')
  }

  // ---- Import ----
  const importFiles = async (fileList) => {
    const files = Array.from(fileList || [])
    if (!files.length) return
    const target = activeAlbum && !activeAlbum.system ? activeAlbum.id : null
    let done = 0
    for (const file of files) {
      const kind = kindOf(file)
      done++
      setBusy(`Adding ${done} of ${files.length}…`)
      if (!kind) continue
      const { thumb, duration } = await makeThumb(file, kind)
      await vdb.saveItem({
        id: newId(kind === 'video' ? 'vid' : 'img'),
        kind,
        name: file.name || (kind === 'video' ? 'Video' : 'Photo'),
        size: file.size || 0,
        albumIds: target ? [target] : [],
        deletedAt: null,
        createdAt: Date.now(),
        thumb,
        duration,
      }, file)
    }
    setBusy('')
    await refresh()
  }

  // ---- Delete / restore / forever ----
  const moveToRestore = async (item) => {
    await vdb.patchItems([item.id], { deletedAt: Date.now() })
    setViewing(null)
    await refresh()
  }
  const restoreItems = async (ids) => {
    await vdb.patchItems(ids, { deletedAt: null })
    await refresh()
  }
  const deleteForeverItems = async (ids) => {
    const label = ids.length === 1 ? 'this item' : `these ${ids.length} items`
    if (!confirm(`Delete ${label} forever? This cannot be undone.`)) return
    await vdb.deleteForever(ids)
    await refresh()
  }

  const togglePick = (id) => setPicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })

  if (!ready) return <div className="safe-hint" style={{ padding: 24 }}>Opening your Safe…</div>

  return (
    <div className="safe-page">
      <div className="safe-head">
        <div>
          <h2>Private Safe</h2>
          <span className="safe-hint">{items.length} item{items.length === 1 ? '' : 's'} stored</span>
        </div>
        <label className="safe-btn">
          <Icon name="plus" size={16} /> Add
          <input type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { importFiles(e.target.files); e.target.value = '' }} />
        </label>
      </div>

      <div className="safe-albums">
        {albums.map(a => (
          <div key={a.id} className={'safe-album' + (view === a.id ? ' on' : '')}>
            <button className="safe-album-main" onClick={() => setView(a.id)}>
              <Icon name="folder" size={18} />
              <span>{a.name}</span>
              <em>{counts[a.id] || 0}</em>
            </button>
            <button className="safe-album-more" onClick={() => setMenuFor(a)} aria-label="Album options"><Icon name="more" size={16} /></button>
          </div>
        ))}
        <button className="safe-album add" onClick={() => setModal({ mode: 'create' })}>
          <Icon name="plus" size={16} /><span>New album</span>
        </button>
        <button className={'safe-album' + (view === RESTORE ? ' on' : '')} onClick={() => setView(RESTORE)}>
          <span className="safe-album-main"><Icon name="restore" size={18} /><span>Restore</span><em>{counts[RESTORE] || 0}</em></span>
        </button>
      </div>

      {busy && <div className="safe-hint">{busy}</div>}

      {view === RESTORE && shown.length > 0 && (
        <div className="safe-bulkbar">
          <span className="safe-hint">Deleted items wait here until you restore or delete them.</span>
          <div className="safe-row">
            {picked.size > 0 && <>
              <button className="safe-btn" onClick={async () => { await restoreItems([...picked]); setPicked(new Set()) }}>Restore {picked.size}</button>
              <button className="safe-btn danger" onClick={async () => { await deleteForeverItems([...picked]); setPicked(new Set()) }}>Delete {picked.size}</button>
            </>}
            {picked.size === 0 && <button className="safe-btn danger" onClick={() => deleteForeverItems(shown.map(i => i.id))}>Empty restore</button>}
          </div>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="safe-empty">
          <Icon name={view === RESTORE ? 'restore' : 'image'} size={34} />
          <h3>{view === RESTORE ? 'Nothing to restore' : 'Nothing here yet'}</h3>
          <p>{view === RESTORE ? 'Deleted photos and videos show up here.' : 'Tap Add to bring photos and videos in from your gallery.'}</p>
        </div>
      ) : (
        <div className="safe-grid">
          {shown.map(item => (
            <div key={item.id} className={'safe-tile' + (picked.has(item.id) ? ' picked' : '')}
              onClick={() => (view === RESTORE ? togglePick(item.id) : setViewing(item))}>
              <Thumb blob={item.thumb} kind={item.kind} duration={item.duration} />
              <div className="safe-tile-name">{item.name}</div>
              {view === RESTORE && (
                <div className="safe-tile-actions" onClick={e => e.stopPropagation()}>
                  <button className="safe-link" onClick={() => restoreItems([item.id])}>Restore</button>
                  <button className="safe-link danger" onClick={() => deleteForeverItems([item.id])}>Delete</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {viewing && <Viewer item={viewing} onClose={() => setViewing(null)} onTrash={moveToRestore} />}

      {menuFor && (
        <div className="safe-overlay" onClick={() => setMenuFor(null)}>
          <div className="safe-modal" onClick={e => e.stopPropagation()}>
            <h3>{menuFor.name}</h3>
            <button className="safe-btn wide" onClick={() => { setModal({ mode: 'rename', album: menuFor }); setMenuFor(null) }}>
              <Icon name="edit" size={16} /> Rename
            </button>
            {!menuFor.system && (
              <button className="safe-btn wide danger" onClick={() => deleteAlbum(menuFor)}>
                <Icon name="trash" size={16} /> Delete album
              </button>
            )}
            <button className="safe-btn wide ghost" onClick={() => setMenuFor(null)}>Close</button>
          </div>
        </div>
      )}

      {modal?.mode === 'create' && (
        <NameModal title="New album" confirmLabel="Create" onCancel={() => setModal(null)} onSubmit={createAlbumNamed} />
      )}
      {modal?.mode === 'rename' && (
        <NameModal title="Rename album" initial={modal.album.name} confirmLabel="Save" onCancel={() => setModal(null)} onSubmit={(n) => renameAlbum(modal.album, n)} />
      )}
    </div>
  )
}

export default function Safe() {
  return (
    <VaultGate>
      <SafeHome />
    </VaultGate>
  )
}
