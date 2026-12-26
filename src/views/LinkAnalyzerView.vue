<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useDownloadStore } from '../stores/downloadStore'
import { useAuthStore } from '../stores/authStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useToastStore } from '../stores/toastStore'
import { useLinkAnalyzerStore } from '../stores/linkAnalyzerStore'
import { storeToRefs } from 'pinia'
import BackButton from '../components/BackButton.vue'
import ContextMenu from '../components/ContextMenu.vue'
import { useContextMenu } from '../composables/useContextMenu'
import { useI18n } from 'vue-i18n'

const { t, locale } = useI18n()
const router = useRouter()
const route = useRoute()
const downloadStore = useDownloadStore()
const authStore = useAuthStore()
const settingsStore = useSettingsStore()
const toastStore = useToastStore()

// The analyzer's state and its long-running jobs live in a store, so leaving the
// tab neither loses the result nor wastes a match that is still running (#185).
const analyzer = useLinkAnalyzerStore()
const {
  linkInput, isAnalyzing, error, result, serverPort,
  spotifyResult, ytmusicResult, isConverting, conversionResult, conversionProgress,
  targetService, targetDefaulted, bothPreference, trackOverrides, qobuzResult,
  batch, batchRunning, batchSelected, batchReady, batchDone, batchDownloading
} = storeToRefs(analyzer)
const { extractLinks, analyzeLink, selectBatchRow, clearBatch, convertSpotifyToDeezer, convertYTMusicToDeezer } = analyzer

const conversionSource = computed<'spotify' | 'ytmusic' | null>(() =>
  ytmusicResult.value ? 'ytmusic' : spotifyResult.value ? 'spotify' : null
)
const conversionSourceResult = computed(() => ytmusicResult.value || spotifyResult.value)
const runConversion = () =>
  conversionSource.value === 'ytmusic' ? convertYTMusicToDeezer() : convertSpotifyToDeezer()

const deezerConnected = computed(() => authStore.isLoggedIn)
const qobuzConnected = computed(() => settingsStore.isQobuzLinked)

// Resolve which service a both-mode track downloads from: a valid per-track
// override wins; otherwise the global preference, falling back to the other
// service when the preferred one doesn't have it. null = on neither service.
function resolvedServiceFor(m: any): 'deezer' | 'qobuz' | null {
  const hasD = !!m.deezer, hasQ = !!m.qobuz
  const override = trackOverrides.value[m.spotify?.id]
  if (override === 'deezer' && hasD) return 'deezer'
  if (override === 'qobuz' && hasQ) return 'qobuz'
  if (bothPreference.value === 'qobuz') return hasQ ? 'qobuz' : (hasD ? 'deezer' : null)
  return hasD ? 'deezer' : (hasQ ? 'qobuz' : null)
}

// Click a lit cell to force that track to that service (no-op if unavailable).
function chooseService(m: any, service: 'deezer' | 'qobuz') {
  if (service === 'deezer' && !m.deezer) return
  if (service === 'qobuz' && !m.qobuz) return
  trackOverrides.value = { ...trackOverrides.value, [m.spotify.id]: service }
}

// Download tally for the both-mode button: how many resolve to each service.
const bothCounts = computed(() => {
  const matched = conversionResult.value?.matched || []
  let deezer = 0, qobuz = 0
  for (const m of matched) {
    const s = resolvedServiceFor(m)
    if (s === 'deezer') deezer++
    else if (s === 'qobuz') qobuz++
  }
  return { deezer, qobuz, total: deezer + qobuz }
})

const qobuzDownloading = ref(false)

// Route one row through the same download action its detail view uses.
async function downloadBatchRow(i: number) {
  const row = batch.value[i]
  if (!row?.snapshot || row.status !== 'ready') return
  selectBatchRow(i)
  if (row.kind === 'qobuz') await downloadQobuz()
  else if (row.kind === 'spotify' || row.kind === 'ytmusic') await downloadConvertedTracks()
  else await handleDownload()
}

async function downloadAllReady() {
  if (batchDownloading.value) return
  batchDownloading.value = true
  let n = 0
  try {
    for (let i = 0; i < batch.value.length; i++) {
      // Artists have no direct download; their detail action navigates to the
      // artist page, which would yank the user off this screen mid-run.
      if (batch.value[i].status !== 'ready' || batch.value[i].type === 'artist') continue
      await downloadBatchRow(i)
      n++
    }
    toastStore.success(t('notifications.queuedLinks', { n, total: batch.value.length }))
  } finally {
    batchDownloading.value = false
  }
}

// Get the actual server port on mount
onMounted(async () => {
  if (window.electronAPI) {
    serverPort.value = await window.electronAPI.getServerPort()
  }
  // Default the target service by what's connected: Both when both services are
  // live (the richest view), otherwise whichever single service is available.
  // Only the first time, so coming back to the tab keeps the user's choice.
  if (!targetDefaulted.value) {
    if (deezerConnected.value && qobuzConnected.value) targetService.value = 'both'
    else if (qobuzConnected.value && !deezerConnected.value) targetService.value = 'qobuz'
    else targetService.value = 'deezer'
    targetDefaulted.value = true
  }
  // Auto-analyze if URL passed via query parameter (from Search redirect),
  // unless that link is the one already shown.
  if (route.query.url && route.query.url !== linkInput.value) {
    linkInput.value = route.query.url as string
    analyzeLink()
  }
})

// Format duration from seconds to MM:SS or HH:MM:SS
function formatDuration(seconds: number): string {
  if (!seconds) return '-'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }
  return `${minutes}:${secs.toString().padStart(2, '0')}`
}

// Format date to readable format
function formatDate(dateStr: string): string {
  if (!dateStr) return '-'
  try {
    const date = new Date(dateStr + 'T00:00:00')
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
  } catch {
    return dateStr
  }
}

// Format large numbers with commas
function formatNumber(num: number): string {
  if (!num && num !== 0) return '-'
  return num.toLocaleString()
}

// Get cover image URL (largest available)
const coverUrl = computed(() => {
  if (!result.value?.data) return ''
  const data = result.value.data
  return data.cover_xl || data.cover_big || data.cover_medium ||
         data.picture_xl || data.picture_big || data.picture_medium ||
         data.album?.cover_xl || data.album?.cover_big || data.album?.cover_medium || ''
})

// Get title based on content type
const title = computed(() => {
  if (!result.value?.data) return ''
  return result.value.data.title || result.value.data.name || ''
})

// Get subtitle (artist name or creator)
const subtitle = computed(() => {
  if (!result.value?.data) return ''
  const data = result.value.data
  if (result.value.type === 'playlist') {
    return result.value.creator || data.creator?.name || t('common.unknownCreator')
  }
  return data.artist?.name || ''
})

// Collect the track ids a Qobuz analyze result implies (single track, or all
// tracks of an album/playlist).
// Route to the source-aware detail view for an analyzed Qobuz link. Tracks
// route to their album (no track detail page exists — same rule as Deezer).
const qobuzDetailRoute = computed(() => {
  const q = qobuzResult.value
  if (!q) return null
  if (q.type === 'track') {
    const albumId = q.data?.album?.id
    return albumId ? { path: `/album/${albumId}`, query: { source: 'qobuz' } } : null
  }
  if (q.type === 'album' || q.type === 'playlist' || q.type === 'artist') {
    return { path: `/${q.type}/${q.id}`, query: { source: 'qobuz' } }
  }
  return null
})

function qobuzTrackIds(q: any): (string | number)[] {
  if (!q) return []
  if (q.type === 'track') return [q.id]
  const items = q.data?.tracks?.items || []
  return items.map((t: any) => t.id).filter(Boolean)
}

async function downloadQobuz() {
  const q = qobuzResult.value
  if (!q) return
  qobuzDownloading.value = true
  try {
    if (q.type === 'album' || q.type === 'playlist') {
      // Grouped: one Transfer Rack row aggregating all tracks (like Deezer albums).
      await downloadStore.addQobuzAlbumDownload(q)
      const n = qobuzTrackIds(q).length
      toastStore.success(t('notifications.queuedQobuzItem', { title: q.data?.title || 'Qobuz ' + q.type, count: n }))
    } else {
      // Single track. A non-OK response must NOT toast success — surface the
      // server's actual error instead.
      const resp = await fetch(`http://localhost:${serverPort.value}/api/qobuz/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: q.id }),
      })
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({} as any))
        throw new Error(err.error || `server returned HTTP ${resp.status}`)
      }
      toastStore.success(t('notifications.queuedQobuzTrack'))
    }
  } catch (e: any) {
    toastStore.error(t('notifications.qobuzDownloadFailed', { message: e.message }))
  } finally {
    qobuzDownloading.value = false
  }
}

async function downloadConvertedTracks() {
  if (!conversionResult.value?.matched) {
    toastStore.error(t('notifications.noConversionResults'))
    return
  }

  const sourcePlaylistName =
    conversionSourceResult.value?.data?.name ||
    (conversionSource.value === 'ytmusic' ? t('analyzer.ytmusicPlaylist') : t('analyzer.spotifyPlaylist'))
  const coverUrl =
    conversionSourceResult.value?.data?.images?.[0]?.url ||
    conversionSourceResult.value?.data?.album?.images?.[0]?.url ||
    ''

  // Both-services matrix: each matched track downloads from its resolved
  // service (override or preference+fallback) as one mixed playlist row.
  if (conversionResult.value.service === 'both') {
    const tracks: { id: number; service: 'deezer' | 'qobuz' }[] = []
    for (const m of conversionResult.value.matched) {
      const svc = resolvedServiceFor(m)
      if (!svc) continue
      const hit = svc === 'qobuz' ? m.qobuz : m.deezer
      if (hit && hit.id) tracks.push({ id: Number(hit.id), service: svc })
    }
    if (tracks.length === 0) {
      toastStore.error(t('notifications.noDownloadableTracks'))
      return
    }
    try {
      await downloadStore.addMixedBatchDownload({
        tracks,
        playlistName: sourcePlaylistName,
        title: sourcePlaylistName,
        cover: coverUrl,
        totalTracks: tracks.length
      })
      toastStore.success(t('notifications.addedTracksToQueue', { count: tracks.length }))
    } catch (err: any) {
      toastStore.error(t('notifications.downloadStartFailed', { message: err.message || t('common.unknownError') }))
    }
    return
  }

  // Which service these matches resolved against (server echoes it; default deezer).
  const service: 'deezer' | 'qobuz' = conversionResult.value.service === 'qobuz' ? 'qobuz' : 'deezer'
  const serviceLabel = service === 'qobuz' ? 'Qobuz' : 'Deezer'

  // Collect matched track IDs. Prefer the neutral `match` field (2.4); fall back
  // to the legacy `deezer`/`deezerTrack` shape for older responses.
  const trackIds: number[] = []
  for (const m of conversionResult.value.matched) {
    const hit = m.match || m.deezer || m.deezerTrack
    if (hit && hit.id) {
      trackIds.push(Number(hit.id))
    }
  }

  if (trackIds.length === 0) {
    toastStore.error(t('notifications.noMatchingTracks', { service: serviceLabel }))
    return
  }

  // Single batch request — the server queues all tracks and returns one set of IDs.
  // The download store tracks them as a single playlist item with unified progress
  // and routes to the matching service's batch endpoint.
  try {
    await downloadStore.addBatchDownload({
      trackIds,
      playlistName: sourcePlaylistName,
      title: sourcePlaylistName,
      cover: coverUrl,
      totalTracks: trackIds.length,
      service
    })
    toastStore.success(t('notifications.addedTracksToQueue', { count: trackIds.length }))
  } catch (err: any) {
    toastStore.error(t('notifications.downloadStartFailed', { message: err.message || t('common.unknownError') }))
  }
}

async function handleDownload() {
  if (!result.value || !authStore.isLoggedIn) return

  const { type, id, data } = result.value

  switch (type) {
    case 'track':
      // Construct a proper Track object for addDownload
      await downloadStore.addDownload({
        id,
        title: data.title,
        artist: data.artist || { id: 0, name: t('common.unknownArtist') },
        album: data.album,
        duration: data.duration || 0,
        cover: data.album?.cover_medium || ''
      })
      break
    case 'album':
      // Construct an Album object for addAlbumDownload
      // The server will fetch the actual tracks
      const albumObj = {
        id,
        title: data.title,
        artist: data.artist || { id: 0, name: t('common.unknownArtist') },
        cover_medium: data.cover_medium || '',
        cover_big: data.cover_big || '',
        cover_xl: data.cover_xl || '',
        nb_tracks: data.nb_tracks || 0
      }
      // Create placeholder tracks array based on track count
      const albumTracks = Array(data.nb_tracks || 0).fill({ id: 0, title: '', artist: { id: 0, name: '' }, duration: 0 })
      await downloadStore.addAlbumDownload(albumObj, albumTracks)
      break
    case 'playlist':
      // Construct a Playlist object for addPlaylistDownload
      const playlistObj = {
        id,
        title: data.title,
        creator: data.creator || { id: 0, name: t('common.unknown') },
        picture_medium: data.picture_medium || '',
        picture_big: data.picture_big || '',
        nb_tracks: data.nb_tracks || 0
      }
      // Create placeholder tracks array based on track count
      const playlistTracks = Array(data.nb_tracks || 0).fill({ id: 0, title: '', artist: { id: 0, name: '' }, duration: 0 })
      await downloadStore.addPlaylistDownload(playlistObj, playlistTracks)
      break
    case 'artist':
      // Navigate to artist page for download options
      router.push(`/artist/${id}`)
      break
  }
}

function navigateToContent() {
  if (!result.value) return
  const { type, id, data } = result.value
  // For tracks, navigate to the album instead (no track detail page exists)
  if (type === 'track' && data?.album?.id) {
    router.push(`/album/${data.album.id}`)
  } else {
    router.push(`/${type}/${id}`)
  }
}

function handlePaste(e: ClipboardEvent) {
  // Auto-analyze on paste if it looks like a Deezer or Spotify URL
  const text = e.clipboardData?.getData('text') || ''
  if (extractLinks(text).length > 0) {
    // Let the paste happen first, then analyze
    setTimeout(() => {
      analyzeLink()
    }, 100)
  }
}

// Deezer availability country codes. Names come from Intl.DisplayNames in the
// active locale, flags from the regional-indicator code points.
const countryCodes = new Set([
  'AD', 'AE', 'AF', 'AG', 'AL', 'AM', 'AO', 'AR', 'AT', 'AU', 'AZ', 'BA', 'BB', 'BD', 'BE', 'BF',
  'BG', 'BH', 'BJ', 'BN', 'BO', 'BR', 'BS', 'BW', 'BY', 'BZ', 'CA', 'CD', 'CH', 'CI', 'CL', 'CM',
  'CN', 'CO', 'CR', 'CV', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE', 'EG', 'ES',
  'FI', 'FJ', 'FR', 'GA', 'GB', 'GD', 'GE', 'GH', 'GM', 'GN', 'GQ', 'GR', 'GT', 'GW', 'HK', 'HN',
  'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IN', 'IQ', 'IS', 'IT', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH',
  'KM', 'KR', 'KW', 'KZ', 'LA', 'LB', 'LC', 'LK', 'LR', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD',
  'ME', 'MG', 'MK', 'ML', 'MN', 'MR', 'MT', 'MU', 'MW', 'MX', 'MY', 'MZ', 'NA', 'NE', 'NG', 'NI',
  'NL', 'NO', 'NP', 'NZ', 'OM', 'PA', 'PE', 'PG', 'PH', 'PK', 'PL', 'PS', 'PT', 'PY', 'QA', 'RO',
  'RS', 'RU', 'RW', 'SA', 'SC', 'SE', 'SG', 'SI', 'SK', 'SL', 'SN', 'SV', 'TD', 'TG', 'TH', 'TJ',
  'TN', 'TR', 'TT', 'TW', 'TZ', 'UA', 'UG', 'US', 'UY', 'UZ', 'VE', 'VN', 'ZA', 'ZM', 'ZW'
])

const regionNames = computed(() => {
  try {
    return new Intl.DisplayNames([locale.value], { type: 'region' })
  } catch {
    return null
  }
})

function getCountryInfo(code: string): { name: string; flag: string } {
  if (!countryCodes.has(code)) return { name: code, flag: '🏳️' }
  let name = code
  try {
    name = regionNames.value?.of(code) || code
  } catch {
    // Unknown region code: fall back to the code itself
  }
  const flag = String.fromCodePoint(...code.toUpperCase().split('').map(c => 0x1f1e6 + c.charCodeAt(0) - 65))
  return { name, flag }
}

// Metadata rows based on content type - paired for 2-column layout
const metadataRows = computed(() => {
  if (!result.value?.data) return []

  const data = result.value.data
  const type = result.value.type
  // Return pairs of [left, right] for 2-column layout
  const pairs: { left: { label: string; value: string }; right?: { label: string; value: string } }[] = []

  switch (type) {
    case 'track':
      // Match original deemix-gui 2-column layout
      pairs.push({
        left: { label: t('analyzer.fields.id'), value: String(result.value.id) },
        right: { label: t('analyzer.fields.type'), value: t('analyzer.types.track') }
      })
      pairs.push({
        left: { label: t('analyzer.fields.title'), value: data.title || '-' },
        right: { label: t('analyzer.fields.artist'), value: data.artist?.name || '-' }
      })
      pairs.push({
        left: { label: t('analyzer.fields.album'), value: data.album?.title || '-' },
        right: { label: t('analyzer.fields.duration'), value: formatDuration(data.duration) }
      })
      pairs.push({
        left: { label: t('analyzer.fields.isrc'), value: result.value.isrc || '-' },
        right: { label: t('analyzer.fields.releaseDate'), value: formatDate(data.release_date) }
      })
      pairs.push({
        left: { label: t('analyzer.fields.bpm'), value: result.value.bpm ? String(result.value.bpm) : '-' },
        right: { label: t('analyzer.fields.trackNumber'), value: `${data.track_position || '-'} / ${data.disk_number || 1}` }
      })
      pairs.push({
        left: { label: t('analyzer.fields.explicit'), value: data.explicit_lyrics ? t('common.yes') : t('common.no') },
        right: { label: t('analyzer.fields.readable'), value: result.value.readable ? t('common.yes') : t('common.no') }
      })
      pairs.push({
        left: { label: t('analyzer.fields.available'), value: result.value.available ? t('common.yes') : t('common.no') }
      })
      break

    case 'album':
      pairs.push({
        left: { label: t('analyzer.fields.id'), value: String(result.value.id) },
        right: { label: t('analyzer.fields.type'), value: t('analyzer.types.album') }
      })
      pairs.push({
        left: { label: t('analyzer.fields.title'), value: data.title || '-' },
        right: { label: t('analyzer.fields.artist'), value: data.artist?.name || '-' }
      })
      pairs.push({
        left: { label: t('analyzer.fields.releaseDate'), value: formatDate(data.release_date) },
        right: { label: t('analyzer.fields.trackCount'), value: formatNumber(result.value.trackCount) }
      })
      pairs.push({
        left: { label: t('analyzer.fields.duration'), value: formatDuration(data.duration) },
        right: { label: t('analyzer.fields.upc'), value: result.value.upc || '-' }
      })
      pairs.push({
        left: { label: t('analyzer.fields.label'), value: result.value.label || '-' },
        right: { label: t('analyzer.fields.genres'), value: result.value.genres?.join(', ') || '-' }
      })
      pairs.push({
        left: { label: t('analyzer.fields.recordType'), value: data.record_type || '-' },
        right: { label: t('analyzer.fields.explicit'), value: data.explicit_lyrics ? t('common.yes') : t('common.no') }
      })
      break

    case 'artist':
      pairs.push({
        left: { label: t('analyzer.fields.id'), value: String(result.value.id) },
        right: { label: t('analyzer.fields.type'), value: t('analyzer.types.artist') }
      })
      pairs.push({
        left: { label: t('analyzer.fields.name'), value: data.name || '-' },
        right: { label: t('analyzer.fields.fanCount'), value: formatNumber(result.value.fanCount) }
      })
      pairs.push({
        left: { label: t('analyzer.fields.albumCount'), value: formatNumber(result.value.albumCount) }
      })
      break

    case 'playlist':
      pairs.push({
        left: { label: t('analyzer.fields.id'), value: String(result.value.id) },
        right: { label: t('analyzer.fields.type'), value: t('analyzer.types.playlist') }
      })
      pairs.push({
        left: { label: t('analyzer.fields.title'), value: data.title || '-' },
        right: { label: t('analyzer.fields.creator'), value: result.value.creator || '-' }
      })
      pairs.push({
        left: { label: t('analyzer.fields.trackCount'), value: formatNumber(result.value.trackCount) },
        right: { label: t('analyzer.fields.duration'), value: formatDuration(result.value.totalDuration) }
      })
      pairs.push({
        left: { label: t('analyzer.fields.public'), value: result.value.isPublic ? t('common.yes') : t('common.no') },
        right: { label: t('analyzer.fields.fans'), value: formatNumber(data.fans) }
      })
      break
  }

  return pairs
})

// Context menu for metadata values
const { menuState, openMenu, closeMenu, copyToClipboard, pasteFromClipboard } = useContextMenu()
const contextMenuValue = ref('')
const contextMenuLabel = ref('')
const contextMenuMode = ref<'copy' | 'input'>('copy')

function openMetadataMenu(e: MouseEvent, label: string, value: string) {
  if (value && value !== '-') {
    contextMenuValue.value = value
    contextMenuLabel.value = label
    contextMenuMode.value = 'copy'
    openMenu(e)
  }
}

function openInputMenu(e: MouseEvent) {
  contextMenuMode.value = 'input'
  openMenu(e)
}

const contextMenuItems = computed(() => {
  if (contextMenuMode.value === 'input') {
    return [
      {
        label: t('common.paste'),
        icon: 'paste',
        action: async () => {
          const text = await pasteFromClipboard()
          if (text) {
            linkInput.value = text
          }
        }
      },
      {
        label: t('common.copy'),
        icon: 'copy',
        action: () => copyToClipboard(linkInput.value, t('contextMenu.link')),
        disabled: !linkInput.value
      }
    ]
  }
  return [
    {
      label: t('common.copyLabel', { label: contextMenuLabel.value }),
      icon: 'copy',
      action: () => copyToClipboard(contextMenuValue.value, contextMenuLabel.value)
    }
  ]
})

// Paste link function (for paste button)
async function pasteLink() {
  const text = await pasteFromClipboard()
  if (text) {
    linkInput.value = text
  }
}

</script>

<template>
  <div class="space-y-6">
    <!-- Back Button -->
    <BackButton />

    <!-- Header -->
    <div class="mb-6">
      <h1 class="font-display uppercase text-[22px] tracking-[0.02em] mb-2">{{ t('analyzer.title') }}</h1>
      <p class="text-foreground-muted">
        {{ t('analyzer.subtitle') }}
      </p>
    </div>

    <!-- Input Section — LINK command bar -->
    <div>
      <form @submit.prevent="analyzeLink">
        <div class="flex items-stretch h-14 border border-white/[0.08] bg-background-secondary/70 focus-within:border-primary-500/50 transition-colors">
          <span class="flex items-center px-3.5 font-mono text-[11px] font-bold tracking-[0.1em] bg-primary-500 text-background-main select-none">LINK</span>
          <input
            v-model="linkInput"
            type="text"
            :placeholder="t('analyzer.placeholder')"
            class="flex-1 min-w-0 bg-transparent border-none outline-none font-mono text-[13px] px-4 text-foreground placeholder:text-foreground-muted caret-primary-500"
            @paste="handlePaste"
            @contextmenu="openInputMenu"
          />
          <!-- Paste Button -->
          <button
            type="button"
            @click="pasteLink"
            class="flex items-center gap-1.5 px-3.5 border-l border-white/[0.08] font-mono text-[10.5px] uppercase tracking-[0.12em] text-foreground-muted hover:text-primary-500 transition-colors"
            :title="t('common.pasteFromClipboard')"
          >
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
            </svg>
            <span class="hidden sm:inline">{{ t('common.paste') }}</span>
          </button>
          <button
            type="submit"
            :disabled="isAnalyzing || !linkInput.trim()"
            class="flex items-center gap-2 px-5 font-mono text-[11px] uppercase tracking-[0.1em] bg-primary-500 text-background-main hover:bg-primary-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <svg v-if="isAnalyzing" class="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
            </svg>
            <span>{{ isAnalyzing ? t('analyzer.analyzing') : t('analyzer.analyze') }}</span>
          </button>
        </div>
      </form>
    </div>

    <!-- Error State -->
    <div v-if="error" class="border border-red-500/30 bg-red-500/10 px-4 py-3">
      <div class="flex items-center gap-3 text-red-400">
        <svg class="w-6 h-6 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
            d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
        <p>{{ error }}</p>
      </div>
    </div>

    <!-- Multi-link batch (#142): one row per pasted link; the detail view below shows the selected row -->
    <div v-if="batch.length" class="bg-background-secondary/60 border border-white/[0.08]">
      <div class="flex items-center gap-3 px-4 py-2.5 border-b border-white/[0.08]">
        <span class="font-mono text-[10.5px] uppercase tracking-[0.12em] text-foreground-muted">
          {{ t('analyzer.batchSummary', { links: batch.length, ready: batchReady }) }}<span v-if="batchDone < batch.length"> · {{ t('analyzer.batchAnalyzed', { done: batchDone, total: batch.length }) }}</span><span v-else-if="batch.length - batchReady > 0"> · {{ t('analyzer.batchFailed', { count: batch.length - batchReady }) }}</span>
        </span>
        <svg v-if="batchRunning" class="animate-spin w-3.5 h-3.5 text-primary-500" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
        </svg>
        <div class="flex-1"></div>
        <button
          type="button"
          :disabled="batchRunning || batchDownloading || batchReady === 0"
          class="px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.1em] bg-primary-500 text-background-main hover:bg-primary-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          @click="downloadAllReady"
        >
          {{ batchDownloading ? t('analyzer.queuing') : t('analyzer.downloadAllReady', { count: batchReady }) }}
        </button>
        <button
          type="button"
          :disabled="batchRunning"
          class="px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.1em] border border-white/[0.1] text-foreground-muted hover:text-foreground disabled:opacity-50 transition-colors"
          @click="clearBatch"
        >
          {{ t('analyzer.clear') }}
        </button>
      </div>
      <div class="max-h-72 overflow-y-auto divide-y divide-white/[0.06]">
        <div
          v-for="(row, i) in batch"
          :key="row.url"
          class="flex items-center gap-3 px-4 py-2 text-sm cursor-pointer hover:bg-white/[0.03]"
          :class="batchSelected === i ? 'bg-primary-500/10' : ''"
          @click="selectBatchRow(i)"
        >
          <span
            class="w-2 h-2 flex-shrink-0 rounded-full"
            :class="row.status === 'ready' ? 'bg-green-400' : row.status === 'failed' ? 'bg-red-400' : row.status === 'analyzing' ? 'bg-primary-500 animate-pulse' : 'bg-white/20'"
          ></span>
          <span class="flex-shrink-0 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] border border-white/[0.1] text-foreground-muted">{{ row.type || row.kind }}</span>
          <div class="flex-1 min-w-0">
            <div class="truncate" :class="row.status === 'failed' ? 'text-foreground-muted' : ''">{{ row.title || row.url }}</div>
            <div v-if="row.status === 'failed'" class="truncate text-xs text-red-400">{{ row.error }}</div>
            <div v-else-if="row.subtitle" class="truncate text-xs text-foreground-muted">{{ row.subtitle }}</div>
          </div>
          <button
            v-if="row.status === 'ready' && row.type !== 'artist'"
            type="button"
            :disabled="batchDownloading"
            class="flex-shrink-0 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.08em] border border-primary-500/40 text-primary-500 hover:bg-primary-500/10 disabled:opacity-50 transition-colors"
            @click.stop="downloadBatchRow(i)"
          >
            {{ t('analyzer.download') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Results Section -->
    <div v-if="result" class="bg-background-secondary/60 border border-white/[0.08] p-5">
      <!-- Cover and Basic Info -->
      <div class="flex gap-6 mb-6">
        <!-- Cover Image -->
        <div class="w-48 h-48 flex-shrink-0 overflow-hidden bg-background-tertiary border border-white/[0.08]">
          <img
            v-if="coverUrl"
            :src="coverUrl"
            :alt="title"
            class="w-full h-full object-cover"
          />
          <div v-else class="w-full h-full flex items-center justify-center text-foreground-muted">
            <svg class="w-16 h-16" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <circle cx="12" cy="12" r="10" stroke-width="1.5"/>
              <circle cx="12" cy="12" r="3" stroke-width="1.5"/>
            </svg>
          </div>
        </div>

        <!-- Title and Actions -->
        <div class="flex-1 min-w-0">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <span
                class="inline-block px-1.5 py-0.5 font-mono text-[10px] tracking-[0.08em] uppercase border mb-2"
                :class="{
                  'bg-primary-500/10 text-primary-400 border-primary-500/30': result.type === 'track',
                  'bg-blue-500/10 text-blue-400 border-blue-500/30': result.type === 'album',
                  'bg-green-500/10 text-green-400 border-green-500/30': result.type === 'artist',
                  'bg-orange-500/10 text-orange-400 border-orange-500/30': result.type === 'playlist'
                }"
              >
                {{ result.type.toUpperCase() }}
              </span>
              <h2 class="text-2xl font-bold truncate">{{ title }}</h2>
              <p v-if="subtitle" class="text-lg text-foreground-muted truncate">{{ subtitle }}</p>
            </div>
          </div>

          <!-- Action Buttons -->
          <div class="flex gap-3 mt-4">
            <button
              v-if="result.type !== 'artist'"
              @click="handleDownload"
              :disabled="!authStore.isLoggedIn || (result.type === 'track' && !result.available)"
              class="btn flex items-center gap-2 font-mono text-[11px] tracking-[0.1em] uppercase"
              :class="(!authStore.isLoggedIn || (result.type === 'track' && !result.available))
                ? 'border border-white/[0.08] text-foreground-muted/50 cursor-not-allowed'
                : 'btn-primary'"
              :title="!authStore.isLoggedIn ? t('analyzer.loginRequired') : (result.type === 'track' && !result.available) ? t('analyzer.notAvailable') : ''"
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {{ t('analyzer.download') }}
            </button>
            <!-- View Details: For tracks, go to album; for others go to their detail page -->
            <button
              v-if="result.type !== 'track' || result.data?.album?.id"
              @click="navigateToContent"
              class="btn btn-secondary flex items-center gap-2 font-mono text-[11px] tracking-[0.1em] uppercase"
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
              </svg>
              {{ result.type === 'track' ? t('analyzer.viewAlbum') : t('analyzer.viewDetails') }}
            </button>
          </div>

          <!-- Download Notice -->
          <p v-if="!authStore.isLoggedIn && result.type !== 'artist'" class="text-sm text-foreground-muted mt-2">
            {{ t('analyzer.loginRequired') }}
          </p>
          <p v-else-if="result.type === 'track' && !result.available" class="text-sm text-red-400 mt-2">
            {{ t('analyzer.notAvailable') }}
          </p>
        </div>
      </div>

      <!-- Metadata Table - 2 Column Layout -->
      <div class="border-t border-white/[0.08] pt-6">
        <div class="flex items-center gap-3 mb-4">
          <h3 class="font-display text-[14px] uppercase tracking-[0.06em]">{{ t('analyzer.metadata') }}</h3>
          <div class="flex-1 h-px bg-white/[0.06]"></div>
        </div>
        <table class="w-full">
          <tbody>
            <tr
              v-for="(pair, index) in metadataRows"
              :key="index"
              class="border-b border-white/[0.06]"
            >
              <!-- Left column -->
              <td class="py-2 pr-4 font-mono text-[10px] tracking-[0.1em] uppercase text-foreground-muted align-top w-28">{{ pair.left.label }}</td>
              <td
                class="py-2 font-mono text-[12.5px] w-1/3 cursor-context-menu hover:text-primary-400 transition-colors"
                @contextmenu="openMetadataMenu($event, pair.left.label, pair.left.value)"
              >{{ pair.left.value }}</td>
              <!-- Right column -->
              <td v-if="pair.right" class="py-2 pr-4 font-mono text-[10px] tracking-[0.1em] uppercase text-foreground-muted align-top w-28 pl-8">{{ pair.right.label }}</td>
              <td
                v-if="pair.right"
                class="py-2 font-mono text-[12.5px] cursor-context-menu hover:text-primary-400 transition-colors"
                @contextmenu="openMetadataMenu($event, pair.right.label, pair.right.value)"
              >{{ pair.right.value }}</td>
              <td v-else colspan="2"></td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Availability Status (for tracks) -->
      <div v-if="result.type === 'track'" class="border-t border-white/[0.08] pt-6 mt-6">
        <div class="flex items-center gap-3 mb-4">
          <h3 class="font-display text-[14px] uppercase tracking-[0.06em]">{{ t('analyzer.availability') }}</h3>
          <div class="flex-1 h-px bg-white/[0.06]"></div>
        </div>
        <div class="flex gap-6">
          <div class="flex items-center gap-2">
            <div
              class="w-6 h-6 flex items-center justify-center border"
              :class="result.readable ? 'bg-green-500/10 border-green-500/30' : 'bg-red-500/10 border-red-500/30'"
            >
              <svg v-if="result.readable" class="w-4 h-4 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
              </svg>
              <svg v-else class="w-4 h-4 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </div>
            <span class="font-mono text-[11px] tracking-[0.08em] uppercase" :class="result.readable ? 'text-green-400' : 'text-red-400'">
              {{ result.readable ? t('analyzer.streamable') : t('analyzer.notStreamable') }}
            </span>
          </div>
          <div class="flex items-center gap-2">
            <div
              class="w-6 h-6 flex items-center justify-center border"
              :class="result.available ? 'bg-green-500/10 border-green-500/30' : 'bg-red-500/10 border-red-500/30'"
            >
              <svg v-if="result.available" class="w-4 h-4 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
              </svg>
              <svg v-else class="w-4 h-4 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </div>
            <span class="font-mono text-[11px] tracking-[0.08em] uppercase" :class="result.available ? 'text-green-400' : 'text-red-400'">
              {{ result.available ? t('analyzer.downloadable') : t('analyzer.notDownloadable') }}
            </span>
          </div>
        </div>
      </div>

      <!-- Countries (for tracks, when authenticated) -->
      <div v-if="result.type === 'track' && result.countries && result.countries.length > 0" class="border-t border-white/[0.08] pt-6 mt-6">
        <div class="flex items-center gap-3 mb-4">
          <h3 class="font-display text-[14px] uppercase tracking-[0.06em]">{{ t('analyzer.countries') }}</h3>
          <div class="flex-1 h-px bg-white/[0.06]"></div>
        </div>
        <div class="space-y-1 max-h-64 overflow-y-auto">
          <div
            v-for="code in result.countries"
            :key="code"
            class="font-mono text-[12px]"
          >
            {{ getCountryInfo(code).flag }} - [{{ code }}] {{ getCountryInfo(code).name }}
          </div>
        </div>
      </div>

      <!-- Login notice for countries -->
      <div v-else-if="result.type === 'track' && !authStore.isLoggedIn" class="border-t border-white/[0.08] pt-6 mt-6">
        <div class="flex items-center gap-3 mb-2">
          <h3 class="font-display text-[14px] uppercase tracking-[0.06em] text-foreground-muted">{{ t('analyzer.countries') }}</h3>
          <div class="flex-1 h-px bg-white/[0.06]"></div>
        </div>
        <p class="text-sm text-foreground-muted">{{ t('analyzer.loginForCountries') }}</p>
      </div>
    </div>

    <!-- Qobuz Results Section (WIP) -->
    <div v-if="qobuzResult" class="bg-background-secondary/60 border border-white/[0.08] p-5">
      <div class="flex items-center gap-4">
        <img
          v-if="qobuzResult.data?.image?.large || qobuzResult.data?.album?.image?.large"
          :src="qobuzResult.data?.image?.large || qobuzResult.data?.album?.image?.large"
          class="w-24 h-24 object-cover border border-white/[0.08]"
          :alt="t('common.cover')"
        />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 mb-1">
            <span class="font-mono text-[10px] tracking-[0.12em] uppercase text-primary-400 border border-primary-500/40 px-1.5 py-0.5">{{ qobuzResult.type }}</span>
            <span class="font-mono text-[10px] tracking-[0.12em] uppercase text-foreground-muted">Qobuz</span>
          </div>
          <h3
            class="text-lg font-semibold truncate"
            :class="{ 'hover:text-qobuz-400 cursor-pointer transition-colors': qobuzDetailRoute }"
            @click="qobuzDetailRoute && router.push(qobuzDetailRoute)"
          >{{ qobuzResult.data?.title }}</h3>
          <p class="text-foreground-muted truncate">
            {{ qobuzResult.data?.performer?.name || qobuzResult.data?.artist?.name }}
          </p>
          <p v-if="qobuzResult.data?.tracks?.total" class="text-sm text-foreground-muted mt-1">{{ qobuzResult.data.tracks.total }} {{ t('common.tracks') }}</p>
        </div>
        <button
          @click="downloadQobuz"
          :disabled="qobuzDownloading"
          class="btn btn-primary font-mono text-[11px] uppercase tracking-[0.12em] disabled:opacity-50 flex-shrink-0"
        >
          <span v-if="qobuzDownloading">{{ t('analyzer.queuing') }}</span>
          <span v-else>{{ t('analyzer.download') + ' ↓' }}</span>
        </button>
      </div>
    </div>

    <!-- Spotify / YouTube Music Results Section -->
    <div v-if="conversionSourceResult" class="bg-background-secondary/60 border border-white/[0.08] p-5">
      <!-- Cover and Basic Info -->
      <div class="flex gap-6 mb-6">
        <!-- Cover Image -->
        <div class="w-48 h-48 flex-shrink-0 overflow-hidden bg-background-tertiary border border-white/[0.08]">
          <img
            v-if="conversionSourceResult.data?.images?.[0]?.url || conversionSourceResult.data?.album?.images?.[0]?.url"
            :src="conversionSourceResult.data?.images?.[0]?.url || conversionSourceResult.data?.album?.images?.[0]?.url"
            :alt="conversionSourceResult.data?.name"
            class="w-full h-full object-cover"
          />
          <div v-else class="w-full h-full flex items-center justify-center text-foreground-muted">
            <svg v-if="conversionSource === 'ytmusic'" class="w-16 h-16 text-[#FF0033]" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 0C5.376 0 0 5.376 0 12s5.376 12 12 12 12-5.376 12-12S18.624 0 12 0zm0 19.104c-3.924 0-7.104-3.18-7.104-7.104S8.076 4.896 12 4.896s7.104 3.18 7.104 7.104-3.18 7.104-7.104 7.104zm0-13.332c-3.432 0-6.228 2.796-6.228 6.228S8.568 18.228 12 18.228s6.228-2.796 6.228-6.228S15.432 5.772 12 5.772zM9.684 15.54V8.46L15.816 12l-6.132 3.54z"/>
            </svg>
            <svg v-else class="w-16 h-16 text-[#1DB954]" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
            </svg>
          </div>
        </div>

        <!-- Title and Actions -->
        <div class="flex-1 min-w-0">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <span
                class="inline-flex items-center gap-1.5 px-1.5 py-0.5 font-mono text-[10px] tracking-[0.08em] uppercase border mb-2"
                :class="conversionSource === 'ytmusic' ? 'bg-[#FF0033]/10 text-[#FF0033] border-[#FF0033]/30' : 'bg-[#1DB954]/10 text-[#1DB954] border-[#1DB954]/30'"
              >
                <svg v-if="conversionSource === 'ytmusic'" class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 0C5.376 0 0 5.376 0 12s5.376 12 12 12 12-5.376 12-12S18.624 0 12 0zm0 19.104c-3.924 0-7.104-3.18-7.104-7.104S8.076 4.896 12 4.896s7.104 3.18 7.104 7.104-3.18 7.104-7.104 7.104zm0-13.332c-3.432 0-6.228 2.796-6.228 6.228S8.568 18.228 12 18.228s6.228-2.796 6.228-6.228S15.432 5.772 12 5.772zM9.684 15.54V8.46L15.816 12l-6.132 3.54z"/>
                </svg>
                <svg v-else class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
                </svg>
                {{ conversionSource === 'ytmusic' ? 'YOUTUBE MUSIC' : 'SPOTIFY' }} {{ conversionSourceResult.type?.toUpperCase() }}
              </span>
              <span v-if="conversionSourceResult.type === 'playlist' && conversionSourceResult.data?.public === true" class="px-1.5 py-0.5 bg-green-500/10 text-green-400 border border-green-500/30 font-mono text-[10px] tracking-[0.08em] font-semibold uppercase">{{ t('analyzer.fields.public') }}</span>
              <span v-if="conversionSourceResult.type === 'playlist' && conversionSourceResult.data?.public === false" class="px-1.5 py-0.5 bg-yellow-500/10 text-yellow-400 border border-yellow-500/30 font-mono text-[10px] tracking-[0.08em] font-semibold uppercase">{{ t('common.private') }}</span>
              <h2 class="text-2xl font-bold truncate">{{ conversionSourceResult.data?.name }}</h2>
              <p v-if="conversionSourceResult.data?.artists?.[0]?.name || conversionSourceResult.data?.owner?.display_name" class="text-lg text-foreground-muted truncate">
                {{ conversionSourceResult.data?.artists?.[0]?.name || conversionSourceResult.data?.owner?.display_name }}
              </p>
            </div>
          </div>

          <!-- Track count info -->
          <p v-if="conversionSourceResult.trackCount" class="text-foreground-muted mt-2">
            {{ conversionSourceResult.trackCount }} {{ t('common.tracks') }}
          </p>

          <!-- Target service picker (2.4): resolve the link against
               Deezer (default) or Qobuz. Hidden once a conversion has run. -->
          <div v-if="!conversionResult" class="mt-4">
            <p class="font-mono text-[9.5px] tracking-[0.2em] uppercase text-foreground-muted mb-1.5">{{ t('analyzer.convertTo') }}</p>
            <div class="inline-flex border border-white/[0.08] p-0.5 gap-0.5 bg-background-main">
              <button
                v-for="svc in (['deezer','qobuz','both'] as const)"
                :key="svc"
                @click="targetService = svc"
                class="font-mono text-[10px] tracking-[0.12em] uppercase px-4 py-1.5 transition-colors"
                :class="targetService === svc
                  ? (svc === 'qobuz' ? 'bg-qobuz-500/20 text-qobuz-400'
                     : svc === 'deezer' ? 'bg-deezer-500/20 text-deezer-400'
                     : 'bg-gradient-to-r from-deezer-500/25 to-qobuz-500/25 text-foreground')
                  : 'text-foreground-muted hover:text-foreground-muted'"
              >
                {{ svc }}
              </button>
            </div>
            <p v-if="targetService === 'both' && !(deezerConnected && qobuzConnected)" class="font-mono text-[10px] text-yellow-400/80 mt-1.5">
              {{ t('analyzer.compareNeedsBoth') }}
            </p>
          </div>

          <!-- Action Buttons -->
          <div class="flex gap-3 mt-4">
            <button
              v-if="!conversionResult"
              @click="runConversion"
              :disabled="isConverting || !authStore.isLoggedIn"
              class="btn flex items-center gap-2 font-mono text-[11px] tracking-[0.1em] uppercase"
              :class="(isConverting || !authStore.isLoggedIn)
                ? 'border border-white/[0.08] text-foreground-muted/50 cursor-not-allowed'
                : conversionSource === 'ytmusic' ? 'bg-[#FF0033] hover:bg-[#e6002e] text-white' : 'bg-[#1DB954] hover:bg-[#1ed760] text-black'"
            >
              <svg v-if="isConverting" class="animate-spin w-5 h-5" fill="none" viewBox="0 0 24 24">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
              </svg>
              <svg v-else class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              {{ isConverting ? t('analyzer.converting') : (targetService === 'both' ? t('analyzer.compareBoth') : targetService === 'qobuz' ? t('analyzer.convertToQobuz') : t('analyzer.convertToDeezer')) }}
            </button>

            <button
              v-if="conversionResult?.matched?.length && conversionResult.service === 'both'"
              @click="downloadConvertedTracks"
              :disabled="!authStore.isLoggedIn || bothCounts.total === 0"
              class="btn btn-primary font-mono text-[11px] tracking-[0.1em] uppercase flex items-center gap-2"
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {{ t('analyzer.downloadTracks', { count: bothCounts.total }) }}<span class="opacity-60 normal-case">&nbsp;· {{ bothCounts.qobuz }} Qobuz, {{ bothCounts.deezer }} Deezer</span>
            </button>
            <button
              v-else-if="conversionResult?.matched?.length"
              @click="downloadConvertedTracks"
              :disabled="!authStore.isLoggedIn"
              class="btn btn-primary font-mono text-[11px] tracking-[0.1em] uppercase flex items-center gap-2"
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {{ t('analyzer.downloadTracks', { count: conversionResult.matched.length }) }}
            </button>
            <p v-if="conversionResult && !conversionResult.matched?.length" class="text-sm text-yellow-400">
              <template v-if="conversionResult.service === 'both'">{{ t('analyzer.noneFoundBoth') }}</template>
              <template v-else>{{ t('analyzer.noneFoundService', { service: conversionResult.service === 'qobuz' ? 'Qobuz' : 'Deezer' }) }}</template>
            </p>
          </div>

          <!-- Conversion progress (2.4): real per-track counts so a long match
               reads as moving, not hung. -->
          <div v-if="isConverting && conversionProgress.total > 0" class="mt-3 max-w-sm">
            <div class="flex items-center justify-between font-mono text-[9.5px] tracking-[0.15em] uppercase text-foreground-muted mb-1">
              <span>{{ t('analyzer.matchingTracks') }}</span>
              <span>{{ conversionProgress.current }} / {{ conversionProgress.total }}</span>
            </div>
            <div class="h-1 bg-white/[0.08] overflow-hidden">
              <div
                class="h-full transition-all duration-300"
                :class="targetService === 'qobuz' ? 'bg-qobuz-500' : conversionSource === 'ytmusic' ? 'bg-[#FF0033]' : 'bg-[#1DB954]'"
                :style="{ width: Math.round((conversionProgress.current / conversionProgress.total) * 100) + '%' }"
              ></div>
            </div>
          </div>

          <p v-if="!authStore.isLoggedIn" class="text-sm text-foreground-muted mt-2">
            {{ t('analyzer.loginRequiredConvert') }}
          </p>
        </div>
      </div>

      <!-- Conversion Results -->
      <div v-if="conversionResult" class="border-t border-white/[0.08] pt-6">
        <div class="flex items-center justify-between mb-4">
          <h3 class="font-display text-[14px] uppercase tracking-[0.06em]">{{ t('analyzer.conversionResults') }}</h3>
          <span class="font-mono text-[10px] tracking-[0.08em] uppercase px-1.5 py-0.5 border" :class="conversionResult.matchRate >= 80 ? 'bg-green-500/10 text-green-400 border-green-500/30' : conversionResult.matchRate >= 50 ? 'bg-yellow-500/10 text-yellow-400 border-yellow-500/30' : 'bg-red-500/10 text-red-400 border-red-500/30'">
            {{ conversionResult.matchRate }}% matched
          </span>
        </div>

        <!-- Cross-service availability matrix (both mode) -->
        <div v-if="conversionResult.service === 'both' && conversionResult.matched?.length" class="space-y-3 mb-4">
          <!-- summary tally -->
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 p-2.5 bg-background-main border border-white/[0.06] text-[11px] text-foreground-muted">
            <span><span class="inline-block w-2 h-2 rounded-sm bg-green-400 mr-1.5 align-middle"></span><b class="text-foreground">{{ conversionResult.summary?.both || 0 }}</b> {{ t('analyzer.onBoth') }}</span>
            <span><span class="inline-block w-2 h-2 rounded-sm bg-qobuz-500 mr-1.5 align-middle"></span><b class="text-foreground">{{ conversionResult.summary?.qobuzOnly || 0 }}</b> {{ t('analyzer.qobuzOnly') }}</span>
            <span><span class="inline-block w-2 h-2 rounded-sm bg-deezer-500 mr-1.5 align-middle"></span><b class="text-foreground">{{ conversionResult.summary?.deezerOnly || 0 }}</b> {{ t('analyzer.deezerOnly') }}</span>
            <span><span class="inline-block w-2 h-2 rounded-sm bg-white/20 mr-1.5 align-middle"></span><b class="text-foreground">{{ conversionResult.summary?.neither || 0 }}</b> {{ t('analyzer.unavailable') }}</span>
          </div>

          <!-- preference control -->
          <div class="flex flex-wrap items-center gap-2 text-[11px] text-foreground-muted">
            <span class="font-mono text-[9.5px] tracking-[0.15em] uppercase">{{ t('analyzer.prefer') }}</span>
            <div class="inline-flex border border-white/[0.08] p-0.5 gap-0.5">
              <button @click="bothPreference = 'qobuz'" class="font-mono text-[10px] tracking-[0.1em] uppercase px-2.5 py-1 transition-colors"
                :class="bothPreference === 'qobuz' ? 'bg-qobuz-500/20 text-qobuz-400' : 'text-foreground-muted hover:text-foreground-muted'">Qobuz</button>
              <button @click="bothPreference = 'deezer'" class="font-mono text-[10px] tracking-[0.1em] uppercase px-2.5 py-1 transition-colors"
                :class="bothPreference === 'deezer' ? 'bg-deezer-500/20 text-deezer-400' : 'text-foreground-muted hover:text-foreground-muted'">Deezer</button>
            </div>
            <span class="opacity-80">{{ t('analyzer.fallbackHint') }}</span>
          </div>

          <!-- matrix header -->
          <div class="grid grid-cols-[1fr_74px_74px] gap-2 px-2.5 font-mono text-[9px] tracking-[0.16em] uppercase text-foreground-muted">
            <span>{{ t('analyzer.types.track') }}</span><span class="text-center">Deezer</span><span class="text-center">Qobuz</span>
          </div>

          <!-- matrix rows -->
          <div class="max-h-80 overflow-y-auto space-y-1">
            <div
              v-for="m in conversionResult.matched"
              :key="m.spotify?.id"
              class="grid grid-cols-[1fr_74px_74px] gap-2 items-center p-2 bg-background-main border border-white/[0.06]"
            >
              <div class="min-w-0">
                <p class="truncate text-[13px]">{{ m.spotify?.name }}</p>
                <p class="truncate text-[11px] text-foreground-muted">{{ m.spotify?.artist }}</p>
              </div>
              <button
                @click="chooseService(m, 'deezer')"
                :disabled="!m.deezer"
                class="flex flex-col items-center justify-center h-10 border rounded-sm transition-colors"
                :class="m.deezer
                  ? (resolvedServiceFor(m) === 'deezer' ? 'bg-deezer-500/10 border-deezer-500 text-deezer-400 ring-1 ring-deezer-500' : 'bg-deezer-500/[0.04] border-deezer-500/30 text-deezer-400/70 hover:border-deezer-500/60')
                  : 'border-white/[0.06] text-foreground-muted/30 cursor-default'"
              >
                <span class="font-mono text-[11px] font-bold leading-none">{{ m.deezer ? 'D' : '—' }}</span>
                <span v-if="m.deezer" class="text-[8px] uppercase tracking-wide opacity-80 mt-0.5">{{ m.deezer.matchType === 'isrc' ? 'ISRC' : m.deezer.confidence + '%' }}</span>
              </button>
              <button
                @click="chooseService(m, 'qobuz')"
                :disabled="!m.qobuz"
                class="flex flex-col items-center justify-center h-10 border rounded-sm transition-colors"
                :class="m.qobuz
                  ? (resolvedServiceFor(m) === 'qobuz' ? 'bg-qobuz-500/10 border-qobuz-500 text-qobuz-400 ring-1 ring-qobuz-500' : 'bg-qobuz-500/[0.04] border-qobuz-500/30 text-qobuz-400/70 hover:border-qobuz-500/60')
                  : 'border-white/[0.06] text-foreground-muted/30 cursor-default'"
              >
                <span class="font-mono text-[11px] font-bold leading-none">{{ m.qobuz ? 'Q' : '—' }}</span>
                <span v-if="m.qobuz" class="text-[8px] uppercase tracking-wide opacity-80 mt-0.5">{{ m.qobuz.matchType === 'isrc' ? 'ISRC' : m.qobuz.confidence + '%' }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Matched Tracks (single-service) -->
        <div v-else-if="conversionResult.matched?.length" class="space-y-2 mb-4">
          <p class="font-mono text-[9.5px] tracking-[0.2em] uppercase text-foreground-muted">{{ t('analyzer.matched', { count: conversionResult.matched.length }) }}</p>
          <div class="max-h-48 overflow-y-auto space-y-1">
            <div
              v-for="match in conversionResult.matched"
              :key="match.spotify?.id || match.spotifyTrack?.id"
              class="flex items-center gap-3 p-2 bg-background-main border border-white/[0.06]"
            >
              <svg class="w-4 h-4 text-green-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
              </svg>
              <span class="truncate text-sm">{{ match.spotify?.name || match.spotifyTrack?.name }}</span>
              <span class="font-mono text-[9.5px] tracking-[0.1em] uppercase text-foreground-muted ml-auto flex-shrink-0">{{ match.matchType === 'isrc' ? 'ISRC' : t('analyzer.matchSearch') }}</span>
            </div>
          </div>
        </div>

        <!-- Unmatched Tracks -->
        <div v-if="conversionResult.unmatched?.length" class="space-y-2">
          <p class="font-mono text-[9.5px] tracking-[0.2em] uppercase text-foreground-muted">{{ t('analyzer.unmatched', { count: conversionResult.unmatched.length }) }}</p>
          <div class="max-h-32 overflow-y-auto space-y-1">
            <div
              v-for="track in conversionResult.unmatched"
              :key="track.id"
              class="flex items-center gap-3 p-2 bg-background-main border border-white/[0.06]"
            >
              <svg class="w-4 h-4 text-red-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
              <span class="truncate text-sm text-foreground-muted">{{ track.name }}<template v-if="track.artist"> - {{ track.artist }}</template></span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div v-else-if="!error && !result" class="text-center py-16">
      <svg class="w-20 h-20 mx-auto text-foreground-muted mb-4 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
          d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
      </svg>
      <p class="text-foreground-muted text-lg mb-2">{{ t('analyzer.getStarted') }}</p>
      <p class="text-foreground-muted text-sm">
        {{ t('analyzer.supported') }}
      </p>
    </div>

    <!-- Context Menu -->
    <ContextMenu
      :show="menuState.show"
      :x="menuState.x"
      :y="menuState.y"
      :items="contextMenuItems"
      @close="closeMenu"
    />
  </div>
</template>
