import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { removeOriginals } from '../utils/originals.js'
import VaultGate, { ChangePassword, RecoverySettings } from '../components/VaultLock.jsx'
import { Icon } from '../components/SafeIcons.jsx'
import * as vdb from '../utils/vaultDb.js'
import { newId, kindOf, makeThumb, formatDuration } from '../utils/vaultMedia.js'

const SYSTEM_ALBUMS = [
  { id: 'all', name: 'All', system: true },
  { id: 'videos', name: 'Videos', system: true },
  { id: 'pictures', name: 'Pictures', system: true },
]
const RESTORE = '__restore__'
const SORTS = [
  { id: 'taken', label: 'Date Taken', defaultDir: 'desc' },
  { id: 'modified', label: 'Time Modified', defaultDir: 'desc' },
  { id: 'size', label: 'Size', defaultDir: 'desc' },
  { id: 'type', label: 'Type', defaultDir: 'asc' },
]
const KINDS = [{ id: 'all', label: 'All' }, { id: 'image', label: 'Pictures' }, { id: 'video', label: 'Videos' }]

const takenOf = (i) => i.takenAt || i.createdAt
const modifiedOf = (i) => i.modifiedAt || i.createdAt

function inAlbum(item, albumId) {
  if (item.deletedAt) return false
  if (albumId === 'all') return true
  if (albumId === 'videos') return item.kind === 'video'
  if (albumId === 'pictures') return item.kind === 'image'
  return (item.albumIds || []).includes(albumId)
}

function sortItems(list, key, dir) {
  const sign = dir === 'asc' ? 1 : -1
  return [...list].sort((a, b) => {
    if (key === 'type' && a.kind !== b.kind) return a.kind < b.kind ? -sign : sign
    const x = key === 'size' ? (a.size || 0) : key === 'modified' ? modifiedOf(a) : takenOf(a)
    const y = key === 'size' ? (b.size || 0) : key === 'modified' ? modifiedOf(b) : takenOf(b)
    return (x - y) * sign
  })
}

// Keeps the sorted order, splitting it into sections by the item's section name.
function groupBySection(list) {
  const order = []
  const map = new Map()
  for (const it of list) {
    const k = it.section || ''
    if (!map.has(k)) { map.set(k, []); order.push(k) }
    map.get(k).push(it)
  }
  return order.map(k => {
    const items = map.get(k)
    return { name: k, items, date: Math.max(...items.map(takenOf)) }
  })
}

const dayLabel = (ts) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const countLabel = (n, kind) => kind === 'image' ? `${n} Pictures` : kind === 'video' ? `${n} Videos` : `${n} Items`
function formatBytes(b) {
  if (!b) return ''
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`
  return `${(b / (1024 * 1024)).toFixed(1)} MB`
}

function Thumb({ blob, kind, duration, className = '' }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!blob) { setUrl(null); return }
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])
  return (
    <div className={'sx-thumb ' + className}>
      {url ? <img src={url} alt="" /> : <div className="sx-thumb-empty"><Icon name={kind === 'video' ? 'play' : 'image'} size={22} /></div>}
      {kind === 'video' && (
        <span className="sx-vid"><Icon name="play" size={9} filled />{duration ? formatDuration(duration) : ''}</span>
      )}
    </div>
  )
}

function Sheet({ onClose, children, tall = false }) {
  return (
    <div className="sx-overlay" onClick={onClose}>
      <div className={'sx-sheet' + (tall ? ' tall' : '')} onClick={e => e.stopPropagation()}>{children}</div>
    </div>
  )
}

function NameSheet({ title, initial = '', confirmLabel, onCancel, onSubmit }) {
  const [name, setName] = useState(initial)
  return (
    <Sheet onClose={onCancel}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSubmit(name.trim().slice(0, 40)) }}>
        <h3 className="sx-sheet-title">{title}</h3>
        <input className="sx-input" autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder="Name" />
        <div className="sx-row">
          <button type="button" className="sx-btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="sx-btn" disabled={!name.trim()}>{confirmLabel}</button>
        </div>
      </form>
    </Sheet>
  )
}

function Viewer({ item, onClose, onTrash, onThumbFile }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let u = null
    vdb.getFile(item.id).then(blob => { if (blob) { u = URL.createObjectURL(blob); setUrl(u) } })
    return () => { if (u) URL.revokeObjectURL(u) }
  }, [item.id])
  return (
    <div className="sx-viewer">
      <div className="sx-bar sx-viewer-top">
        <button className="sx-round" onClick={onClose} aria-label="Back"><Icon name="back" /></button>
        <span className="sx-viewer-name">{item.name}</span>
        <div className="sx-row">
          <label className="sx-round" aria-label="Change cover photo">
            <Icon name="cover" />
            <input type="file" accept="image/*" hidden onChange={(e) => { if (e.target.files[0]) onThumbFile(item, e.target.files[0]); e.target.value = '' }} />
          </label>
          <button className="sx-round" onClick={() => onTrash(item)} aria-label="Delete"><Icon name="trash" /></button>
        </div>
      </div>
      <div className="sx-viewer-body">
        {!url && <span className="sx-hint">Opening…</span>}
        {url && item.kind === 'image' && <img src={url} alt="" />}
        {url && item.kind === 'video' && <video src={url} controls playsInline autoPlay />}
      </div>
    </div>
  )
}

function SafeHome() {
  const navigate = useNavigate()
  const [albums, setAlbums] = useState(SYSTEM_ALBUMS)
  const [items, setItems] = useState([])
  const [albumId, setAlbumId] = useState('all')
  const [kind, setKind] = useState('all')
  const [layout, setLayout] = useState(() => localStorage.getItem('arelse_safe_layout') || 'grid')
  const [sortKey, setSortKey] = useState('taken')
  const [sortDir, setSortDir] = useState('desc')
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sheet, setSheet] = useState(null)
  const [viewing, setViewing] = useState(null)
  const [busy, setBusy] = useState('')
  const [ready, setReady] = useState(false)
  const pressTimer = useRef(null)
  const justLongPressed = useRef(false)

  useEffect(() => {
    (async () => {
      const [savedAlbums, all] = await Promise.all([vdb.getMeta('albums', null), vdb.listItems()])
      if (savedAlbums) setAlbums(savedAlbums)
      setItems(all)
      setReady(true)
    })()
  }, [])

  useEffect(() => { setSelected(new Set()); setEditing(false) }, [albumId, kind])
  useEffect(() => { localStorage.setItem('arelse_safe_layout', layout) }, [layout])

  const refresh = async () => setItems(await vdb.listItems())
  const saveAlbums = async (next) => { setAlbums(next); await vdb.setMeta('albums', next) }

  const isRestore = albumId === RESTORE
  const selectMode = editing || isRestore
  const current = albums.find(a => a.id === albumId)

  const base = isRestore ? items.filter(i => i.deletedAt) : items.filter(i => inAlbum(i, albumId))
  const byKind = isRestore || kind === 'all' ? base : base.filter(i => i.kind === kind)
  const q = search.trim().toLowerCase()
  const filtered = q ? byKind.filter(i => i.name.toLowerCase().includes(q)) : byKind
  const sections = useMemo(() => groupBySection(sortItems(filtered, sortKey, sortDir)), [filtered, sortKey, sortDir])
  const allIds = sections.flatMap(s => s.items.map(i => i.id))

  const albumThumb = (a) => {
    const cover = a.cover && items.find(i => i.id === a.cover && !i.deletedAt)
    if (cover) return cover.thumb
    const first = items.find(i => !i.deletedAt && inAlbum(i, a.id) && i.thumb)
    return first ? first.thumb : null
  }
  const countOf = (a) => items.filter(i => !i.deletedAt && inAlbum(i, a.id)).length
  const binCount = items.filter(i => i.deletedAt).length
  const headerName = isRestore ? 'Restore' : (current ? current.name : 'All')
  const headerCount = isRestore ? `${binCount} in bin` : countLabel(filtered.length, kind)

  const toggleSelect = (id) => setSelected(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  const exitEdit = () => { setEditing(false); setSelected(new Set()) }

  // Long-press a tile to start selecting, like the reference screens.
  const pressStart = (id) => {
    justLongPressed.current = false
    pressTimer.current = setTimeout(() => {
      justLongPressed.current = true
      setEditing(true)
      setSelected(new Set([id]))
    }, 500)
  }
  const pressEnd = () => { if (pressTimer.current) clearTimeout(pressTimer.current); pressTimer.current = null }

  // ---- Import ----
    const importFiles = async (fileList) => {
    const files = Array.from(fileList || [])
    if (!files.length) return
    const target = current && !current.system ? current.id : null
    const imported = []
    let done = 0
    for (const file of files) {
      const k = kindOf(file)
      done++
      setBusy(`Adding ${done} of ${files.length}…`)
      if (!k) continue
      const { thumb, duration } = await makeThumb(file, k)
      const taken = file.lastModified || Date.now()
      await vdb.saveItem({
        id: newId(k === 'video' ? 'vid' : 'img'), kind: k, name: file.name || (k === 'video' ? 'Video' : 'Photo'),
        size: file.size || 0, albumIds: target ? [target] : [], section: '', deletedAt: null,
        createdAt: Date.now(), takenAt: taken, modifiedAt: taken, thumb, duration,
      }, file)
      imported.push(file)
    }
    setBusy('')
    await refresh()
    if (imported.length && confirm(`Also remove ${imported.length} original${imported.length === 1 ? '' : 's'} from your gallery?\n\nAndroid will ask you to confirm.`)) {
      const r = await removeOriginals(imported)
      if (r.asked === 0) alert('No matching originals were found in your gallery, or access was not allowed.')
    }
  }
  
  // ---- Albums ----
  const createAlbum = async (name) => {
    const album = { id: newId('alb'), name, system: false }
    await saveAlbums([...albums, album])
    setSheet(null)
    setAlbumId(album.id)
  }
  const renameAlbum = async (album, name) => {
    await saveAlbums(albums.map(a => a.id === album.id ? { ...a, name } : a))
    setSheet(null)
  }
  const deleteAlbum = async (album) => {
    if (!confirm(`Delete the album "${album.name}"?\n\nThe photos and videos inside are NOT deleted.`)) return
    await saveAlbums(albums.filter(a => a.id !== album.id))
    const touched = items.filter(i => (i.albumIds || []).includes(album.id))
    if (touched.length) {
      await vdb.patchItems(touched.map(i => i.id), r => ({ ...r, albumIds: (r.albumIds || []).filter(x => x !== album.id) }))
      await refresh()
    }
    setSheet(null)
    setAlbumId('all')
  }
  const setAlbumCover = async (album, itemId) => {
    await saveAlbums(albums.map(a => a.id === album.id ? { ...a, cover: itemId } : a))
    setSheet(null)
  }

  // ---- Selection actions ----
  const selectedItems = () => items.filter(i => selected.has(i.id))

  const moveToBin = async (ids) => {
    await vdb.patchItems(ids, { deletedAt: Date.now() })
    await refresh()
    setSelected(new Set())
  }
  const restore = async (ids) => {
    await vdb.patchItems(ids, { deletedAt: null })
    await refresh()
    setSelected(new Set())
  }
  const deleteForever = async (ids) => {
    if (!ids.length) return
    if (!confirm(`Delete ${ids.length === 1 ? 'this item' : `these ${ids.length} items`} forever? This cannot be undone.`)) return
    await vdb.deleteForever(ids)
    await refresh()
    setSelected(new Set())
  }
  const emptyBin = () => deleteForever(items.filter(i => i.deletedAt).map(i => i.id))

  const shareSelected = async () => {
    const files = []
    for (const it of selectedItems()) {
      const blob = await vdb.getFile(it.id)
      if (blob) files.push(new File([blob], it.name, { type: blob.type || (it.kind === 'video' ? 'video/mp4' : 'image/jpeg') }))
    }
    if (!files.length) return
    if (navigator.canShare && navigator.canShare({ files })) {
      try { await navigator.share({ files }) } catch { /* user cancelled */ }
    } else {
      alert('Sharing files is not supported on this device.')
    }
  }

  // Unlock = save copies out of the Safe, then remove them from it.
  const unlockSelected = async () => {
    const chosen = selectedItems()
    if (!chosen.length) return
    if (!confirm(`Unlock ${chosen.length} item${chosen.length === 1 ? '' : 's'}?\n\nThey will be saved out of the Safe and removed from it.`)) return
    for (const it of chosen) {
      const blob = await vdb.getFile(it.id)
      if (!blob) continue
      const u = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = u
      a.download = it.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(u), 5000)
    }
    await vdb.deleteForever(chosen.map(i => i.id))
    await refresh()
    setSelected(new Set())
  }

  const moveSelected = async ({ albumTarget, section }) => {
    const ids = [...selected]
    await vdb.patchItems(ids, (r) => {
      let albumIds = r.albumIds || []
      if (albumTarget) albumIds = [...albumIds.filter(x => x !== albumId), albumTarget]
      const out = { ...r, albumIds: [...new Set(albumIds)], modifiedAt: Date.now() }
      if (section !== undefined) out.section = section
      return out
    })
    await refresh()
    setSheet(null)
    setSelected(new Set())
  }

  const copySelected = async (targetId) => {
    for (const it of selectedItems()) {
      const blob = await vdb.getFile(it.id)
      await vdb.saveItem({ ...it, id: newId(it.kind === 'video' ? 'vid' : 'img'), albumIds: [targetId], createdAt: Date.now(), modifiedAt: Date.now() }, blob)
    }
    await refresh()
    setSheet(null)
    setSelected(new Set())
  }

  const setItemThumb = async (item, file) => {
    const { thumb } = await makeThumb(file, 'image')
    if (thumb) await vdb.patchItems([item.id], { thumb, modifiedAt: Date.now() })
    await refresh()
    setViewing(null)
  }

  const customAlbums = albums.filter(a => !a.system)

  // ---- Sort menu ----
  const pickSort = (s) => {
    if (sortKey === s.id) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(s.id); setSortDir(s.defaultDir) }
    setSheet(null)
  }

  if (!ready) return <div className="sx-hint" style={{ padding: 24 }}>Opening your Safe…</div>

  const tileProps = (item) => ({
    onClick: () => {
      if (justLongPressed.current) { justLongPressed.current = false; return }
      if (selectMode) toggleSelect(item.id)
      else setViewing(item)
    },
    onPointerDown: () => { if (!selectMode) pressStart(item.id) },
    onPointerUp: pressEnd,
    onPointerLeave: pressEnd,
  })

  return (
    <div className="sx-full">
      {editing && (
        <div className="sx-edit-top">
          <button className="sx-red" onClick={exitEdit}>Cancel</button>
          <button className="sx-red" onClick={() => setSelected(new Set(allIds))}>Select All</button>
        </div>
      )}

      <div className="sx-bar sx-topbar">
        <button className="sx-round" onClick={() => (isRestore || albumId !== 'all' ? setAlbumId('all') : navigate('/'))} aria-label="Back">
          <Icon name="back" />
        </button>
        <button className="sx-pill" onClick={() => setSheet('albums')}>
          <span className="sx-pill-thumb">
            <Thumb blob={current ? albumThumb(current) : null} kind="image" className="sx-mini" />
          </span>
          <span className="sx-pill-text">
            <strong>{headerName}</strong>
            <small>{headerCount}</small>
          </span>
          <Icon name="chevronDown" size={18} />
        </button>
        <button className="sx-round" onClick={() => setSearchOpen(o => !o)} aria-label="Search"><Icon name="search" /></button>
        <button className="sx-round" onClick={() => setSheet('more')} aria-label="More"><Icon name="more" /></button>
      </div>

      {searchOpen && (
        <input className="sx-search" autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name" />
      )}

      {!isRestore && (
        <div className="sx-bar sx-segment">
          {KINDS.map(k => (
            <button key={k.id} className={kind === k.id ? 'on' : ''} onClick={() => setKind(k.id)}>{k.label}</button>
          ))}
        </div>
      )}

      <div className="sx-sortbar">
        <button className="sx-sort-label" onClick={() => setSheet('sort')}>
          {SORTS.find(s => s.id === sortKey).label}
        </button>
        <button className="sx-arrows" onClick={() => setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))} aria-label="Toggle order">
          <span className={sortDir === 'asc' ? 'on' : ''}><Icon name="sortUp" size={12} /></span>
          <span className={sortDir === 'desc' ? 'on' : ''}><Icon name="sortDown" size={12} /></span>
        </button>
        <button className="sx-layout" onClick={() => setSheet('more')} aria-label="Layout">
          <Icon name={layout === 'grid' ? 'grid' : 'list'} size={16} />
        </button>
      </div>

      {busy && <div className="sx-hint sx-busy">{busy}</div>}

      {sections.length === 0 ? (
        <div className="sx-empty">
          <Icon name={isRestore ? 'restore' : 'folder'} size={34} />
          <h3>{isRestore ? 'Bin is empty' : 'Nothing here yet'}</h3>
          <p>{isRestore ? 'Deleted items wait here until you restore or delete them.' : 'Tap Add to bring photos and videos in from your gallery.'}</p>
        </div>
      ) : sections.map(sec => (
        <section key={sec.name || 'none'} className="sx-section">
          {(sec.name || sections.length > 1) && (
            <div className="sx-sec-head">
              <span>{sec.name || 'Unsorted'}</span>
              <span>{dayLabel(sec.date)}</span>
            </div>
          )}
          {layout === 'grid' ? (
            <div className="sx-grid">
              {sec.items.map(item => (
                <div key={item.id} className={'sx-cell' + (selected.has(item.id) ? ' picked' : '')} {...tileProps(item)}>
                  <Thumb blob={item.thumb} kind={item.kind} duration={item.duration} />
                  {selectMode && <span className={'sx-check' + (selected.has(item.id) ? ' on' : '')}>{selected.has(item.id) && <Icon name="check" size={12} />}</span>}
                </div>
              ))}
            </div>
          ) : (
            <div className="sx-list">
              {sec.items.map(item => (
                <div key={item.id} className={'sx-item' + (selected.has(item.id) ? ' picked' : '')} {...tileProps(item)}>
                  <Thumb blob={item.thumb} kind={item.kind} duration={item.duration} className="sx-row-thumb" />
                  <div className="sx-row-text">
                    <strong>{item.name}</strong>
                    <small>{[formatBytes(item.size), item.kind === 'video' && item.duration ? formatDuration(item.duration) : ''].filter(Boolean).join(' · ')}</small>
                  </div>
                  <span className="sx-row-date">{dayLabel(takenOf(item))}</span>
                  {selectMode && <span className={'sx-check' + (selected.has(item.id) ? ' on' : '')}>{selected.has(item.id) && <Icon name="check" size={12} />}</span>}
                </div>
              ))}
            </div>
          )}
        </section>
      ))}

      {selectMode ? (
        isRestore ? (
          <div className="sx-bar sx-actionbar">
            <button disabled={!selected.size} onClick={() => restore([...selected])}><Icon name="restore" /><span>Restore</span></button>
            <button disabled={!selected.size} onClick={() => deleteForever([...selected])}><Icon name="trash" /><span>Delete</span></button>
            <button disabled={!binCount} onClick={emptyBin}><Icon name="trash" /><span>Empty bin</span></button>
          </div>
        ) : (
          <div className="sx-bar sx-actionbar">
            <button disabled={!selected.size} onClick={shareSelected}><Icon name="share" /><span>Share</span></button>
            <button disabled={!selected.size} onClick={unlockSelected}><Icon name="unlock" /><span>Unlock</span></button>
            <button disabled={!selected.size} onClick={() => setSheet('move')}><Icon name="move" /><span>Move</span></button>
            <button disabled={!selected.size} onClick={() => setSheet('copy')}><Icon name="copy" /><span>Copy</span></button>
            <button disabled={!selected.size} onClick={() => moveToBin([...selected])}><Icon name="trash" /><span>Delete</span></button>
          </div>
        )
      ) : (
        <label className="sx-bar sx-add">
          <Icon name="folder" size={20} />
          <span>Add</span>
          <input type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { importFiles(e.target.files); e.target.value = '' }} />
        </label>
      )}

      {viewing && (
        <Viewer item={viewing} onClose={() => setViewing(null)} onThumbFile={setItemThumb}
          onTrash={async (it) => { await moveToBin([it.id]); setViewing(null) }} />
      )}

      {sheet === 'albums' && (
        <Sheet onClose={() => setSheet(null)} tall>
          <h3 className="sx-sheet-title">Albums</h3>
          <div className={layout === 'grid' ? 'sx-album-grid' : 'sx-album-list'}>
            {albums.map(a => (
              <button key={a.id} className={'sx-album-card' + (a.id === albumId ? ' on' : '')} onClick={() => { setAlbumId(a.id); setSheet(null) }}>
                <Thumb blob={albumThumb(a)} kind="image" className="sx-album-thumb" />
                <span className="sx-album-name">{a.name}</span>
                <small>{countOf(a)}</small>
              </button>
            ))}
          </div>
          <div className="sx-row">
            <button className="sx-btn ghost" onClick={() => { setAlbumId(RESTORE); setSheet(null) }}>Bin ({binCount})</button>
            <button className="sx-btn" onClick={() => setSheet('newAlbum')}>+ New album</button>
          </div>
        </Sheet>
      )}

      {sheet === 'more' && (
        <Sheet onClose={() => setSheet(null)}>
          <button className="sx-menu" onClick={() => setLayout(l => (l === 'grid' ? 'list' : 'grid'))}>
            <Icon name={layout === 'grid' ? 'list' : 'grid'} /> {layout === 'grid' ? 'List view' : 'Grid view'}
          </button>
          <button className="sx-menu" onClick={() => { setEditing(true); setSelected(new Set()); setSheet(null) }}>
            <Icon name="edit" /> Edit
          </button>
          {!isRestore && (
            <button className="sx-menu" onClick={() => setSheet('cover')}><Icon name="cover" /> Customize cover photo</button>
          )}
          <button className="sx-menu" onClick={() => setSheet('settings')}><Icon name="settings" /> Settings</button>
          {!isRestore && current && <button className="sx-menu" onClick={() => setSheet('rename')}><Icon name="edit" /> Rename album</button>}
          {!isRestore && current && !current.system && (
            <button className="sx-menu danger" onClick={() => deleteAlbum(current)}><Icon name="trash" /> Delete album</button>
          )}
          <button className="sx-menu" onClick={() => setSheet(null)}>Close</button>
        </Sheet>
      )}

      {sheet === 'sort' && (
        <Sheet onClose={() => setSheet(null)}>
          <h3 className="sx-sheet-title">Sort by</h3>
          {SORTS.map(s => (
            <button key={s.id} className={'sx-menu' + (sortKey === s.id ? ' on' : '')} onClick={() => pickSort(s)}>
              <span>{s.label}</span>
              {sortKey === s.id && <span className="sx-dir">{sortDir === 'asc' ? 'Oldest → Latest' : 'Latest → Oldest'}</span>}
            </button>
          ))}
        </Sheet>
      )}

      {sheet === 'cover' && current && (
        <Sheet onClose={() => setSheet(null)} tall>
          <h3 className="sx-sheet-title">Cover for "{current.name}"</h3>
          <div className="sx-grid small">
            {items.filter(i => !i.deletedAt && inAlbum(i, current.id)).map(i => (
              <button key={i.id} className="sx-cell" onClick={() => setAlbumCover(current, i.id)}>
                <Thumb blob={i.thumb} kind={i.kind} duration={i.duration} />
              </button>
            ))}
          </div>
          <button className="sx-btn ghost wide" onClick={() => setAlbumCover(current, null)}>Use automatic cover</button>
        </Sheet>
      )}

      {sheet === 'settings' && (
        <Sheet onClose={() => setSheet(null)}>
          <h3 className="sx-sheet-title">Settings</h3>
          <button className="sx-menu" onClick={() => setSheet('changePwd')}><Icon name="lock" /> Change password</button>
          <button className="sx-menu" onClick={() => setSheet('recovery')}><Icon name="unlock" /> Recovery password</button>
          <button className="sx-menu" onClick={() => setSheet(null)}>Close</button>
        </Sheet>
      )}

      {sheet === 'changePwd' && <Sheet onClose={() => setSheet(null)}><ChangePassword onClose={() => setSheet(null)} /></Sheet>}
      {sheet === 'recovery' && <Sheet onClose={() => setSheet(null)}><RecoverySettings onClose={() => setSheet(null)} /></Sheet>}

      {sheet === 'move' && (
                <MoveSheet current={current} customAlbums={customAlbums} albumThumb={albumThumb} countOf={countOf}
          onClose={() => setSheet(null)} onApply={moveSelected} />
      )}

      {sheet === 'copy' && (
        <Sheet onClose={() => setSheet(null)}>
          <h3 className="sx-sheet-title">Copy to album</h3>
          {customAlbums.length === 0 && <p className="sx-hint">Create an album first.</p>}
                    {customAlbums.map(a => <AlbumRow key={a.id} album={a} thumb={albumThumb(a)} count={countOf(a)} onClick={() => copySelected(a.id)} />)}
          <button className="sx-menu" onClick={() => setSheet(null)}>Cancel</button>
        </Sheet>
      )}

      {sheet === 'rename' && current && (
        <NameSheet title="Rename album" initial={current.name} confirmLabel="Save" onCancel={() => setSheet(null)} onSubmit={(n) => renameAlbum(current, n)} />
      )}
      {sheet === 'newAlbum' && (
        <NameSheet title="New album" confirmLabel="Create" onCancel={() => setSheet(null)} onSubmit={createAlbum} />
      )}
    </div>
  )
}

// Move: to another custom album and/or into a section (grouping) inside this one.
function AlbumRow({ album, thumb, count, onClick }) {
  return (
    <button className="sx-arow" onClick={onClick}>
      <Thumb blob={thumb} kind="image" className="sx-arow-thumb" />
      <span className="sx-arow-name">{album.name}</span>
      <small>{count}</small>
    </button>
  )
}

function MoveSheet({ current, customAlbums, sections, albumThumb, countOf, onClose, onApply }) {
  const [section, setSection] = useState(null)
  const [newSection, setNewSection] = useState('')
  const others = customAlbums.filter(a => !current || a.id !== current.id)
  return (
    <Sheet onClose={onClose} tall>
      <h3 className="sx-sheet-title">Move</h3>
      <p className="sx-hint">Into a section</p>
      <div className="sx-row wrap">
        {sections.filter(Boolean).map(s => (
          <button key={s} className={'sx-chip' + (section === s ? ' on' : '')} onClick={() => setSection(s)}>{s}</button>
        ))}
        <button className={'sx-chip' + (section === '' ? ' on' : '')} onClick={() => setSection('')}>Unsorted</button>
      </div>
      <div className="sx-row">
        <input className="sx-input" placeholder="New section name" value={newSection} onChange={e => setNewSection(e.target.value)} maxLength={40} />
        <button className="sx-btn" disabled={!newSection.trim()} onClick={() => setSection(newSection.trim())}>Use</button>
      </div>
      <button className="sx-btn wide" disabled={section === null} onClick={() => onApply({ section })}>Move here</button>
      {others.length > 0 && <p className="sx-hint">Or move to an album</p>}
      {others.map(a => (
        <AlbumRow key={a.id} album={a} thumb={albumThumb(a)} count={countOf(a)} onClick={() => onApply({ albumTarget: a.id })} />
      ))}
      <button className="sx-menu" onClick={onClose}>Cancel</button>
    </Sheet>
  )
}

export default function Safe() {
  return (
    <VaultGate>
      <SafeHome />
    </VaultGate>
  )
}
