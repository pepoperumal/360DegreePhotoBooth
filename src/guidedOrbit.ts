import { generateOrbitSegment, type CapturedFrame } from './gemini'
import type { PhotoOrbitResult } from './photoOrbit'

const ANGLE_ORDER = ['Front', 'Right', 'Back', 'Left'] as const
const ORBIT_MS = 10_000
const JOIN_MS = 180
const TRIM_SECONDS = 0.25
const HIDDEN_JOIN = 'The tab became hidden while joining the orbit.'

function recordingType() {
  return [
    'video/mp4;codecs="avc1.42E01E"',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ].find((type) => MediaRecorder.isTypeSupported(type))
}

async function joinSegments(clips: Blob[], onStatus: (message: string) => void): Promise<PhotoOrbitResult> {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error('This browser cannot join the orbit clips. Try a recent Chrome or Edge browser.')
  }
  if (!document.createElement('video').canPlayType('video/mp4')) {
    throw new Error('This browser cannot play the generated MP4 clips. Try a recent Chrome or Edge browser.')
  }
  const urls = clips.map((clip) => URL.createObjectURL(clip))
  const videos = urls.map(() => document.createElement('video'))
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let animation = 0
  const timers: number[] = []
  let visibilityListener: (() => void) | undefined
  try {
    await Promise.all(videos.map((video, index) => new Promise<void>((resolve, reject) => {
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error(`Could not decode orbit segment ${index + 1}.`))
      video.src = urls[index]
      video.load()
    })))

    // Skip the eased start and stop of each model-generated transition. Those
    // short holds are what made the camera seem to pause at every saved angle.
    await Promise.all(videos.map((video, index) => new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error(`Could not seek orbit segment ${index + 1}.`)), 5000)
      video.onseeked = () => { window.clearTimeout(timeout); resolve() }
      video.onerror = () => { window.clearTimeout(timeout); reject(new Error(`Could not seek orbit segment ${index + 1}.`)) }
      video.currentTime = TRIM_SECONDS
    })))

    if (document.visibilityState === 'hidden') {
      onStatus('Return to this tab to finish the smooth orbit…')
      await new Promise<void>((resolve) => {
        const visible = () => {
          if (document.visibilityState !== 'visible') return
          document.removeEventListener('visibilitychange', visible)
          resolve()
        }
        document.addEventListener('visibilitychange', visible)
      })
    }

    const canvas = document.createElement('canvas')
    canvas.width = videos[0].videoWidth || 720
    canvas.height = videos[0].videoHeight || 1280
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not prepare the orbit video canvas.')
    stream = canvas.captureStream(24)
    const mimeType = recordingType()
    recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : { videoBitsPerSecond: 8_000_000 })
    const chunks: BlobPart[] = []
    const finished = new Promise<PhotoOrbitResult>((resolve, reject) => {
      recorder!.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
      recorder!.onerror = () => reject(new Error('The browser could not join the orbit clips.'))
      recorder!.onstop = () => {
        const blob = new Blob(chunks, { type: recorder!.mimeType })
        if (!blob.size) reject(new Error('The joined orbit video is empty.'))
        else resolve({ blob, extension: recorder!.mimeType.includes('mp4') ? 'mp4' : 'webm' })
      }
    })
    const segmentMs = (ORBIT_MS + (videos.length - 1) * JOIN_MS) / videos.length
    const starts = videos.map((_, index) => index * (segmentMs - JOIN_MS))
    videos.forEach((video) => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 3
      const visibleSeconds = Math.max(0.5, duration - 2 * TRIM_SECONDS)
      video.playbackRate = visibleSeconds / (segmentMs / 1000)
    })
    let playbackReject: (reason: Error) => void = () => {}
    const playbackError = new Promise<never>((_, reject) => { playbackReject = reject })
    visibilityListener = () => {
      if (document.visibilityState === 'hidden') playbackReject(new Error(HIDDEN_JOIN))
    }
    document.addEventListener('visibilitychange', visibilityListener)
    const startTime = performance.now()
    const paint = () => {
      const elapsed = performance.now() - startTime
      let active = 0
      while (active + 1 < starts.length && elapsed >= starts[active + 1]) active++
      const draw = (video: HTMLVideoElement) => {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
        }
      }
      if (active > 0 && elapsed < starts[active] + JOIN_MS) {
        draw(videos[active - 1])
        context.globalAlpha = Math.max(0, Math.min(1, (elapsed - starts[active]) / JOIN_MS))
        draw(videos[active])
        context.globalAlpha = 1
      } else draw(videos[active])
      animation = requestAnimationFrame(paint)
    }
    onStatus('Smoothing the four moves into one orbit; keep this tab visible…')
    paint()
    recorder.start()
    for (let index = 0; index < videos.length; index++) {
      timers.push(window.setTimeout(() => {
        void videos[index].play().catch((cause) => playbackReject(new Error(`Could not play orbit segment ${index + 1}: ${String(cause)}`)))
      }, starts[index]))
    }
    timers.push(window.setTimeout(() => { if (recorder?.state === 'recording') recorder.stop() }, ORBIT_MS))
    return await Promise.race([finished, playbackError])
  } finally {
    if (visibilityListener) document.removeEventListener('visibilitychange', visibilityListener)
    timers.forEach((timer) => window.clearTimeout(timer))
    cancelAnimationFrame(animation)
    videos.forEach((video) => video.pause())
    if (recorder?.state === 'recording') recorder.stop()
    stream?.getTracks().forEach((track) => track.stop())
    urls.forEach((url) => URL.revokeObjectURL(url))
  }
}

export async function generateGuidedOrbit(
  frames: CapturedFrame[],
  model: string,
  apiKey: string,
  onStatus: (message: string) => void,
): Promise<PhotoOrbitResult> {
  const ordered = ANGLE_ORDER.map((angle) => frames.find((frame) => frame.angle === angle))
  if (ordered.some((frame) => !frame)) throw new Error('Guided full orbit needs all four cameras: Front, Right, Back, and Left.')
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error('This browser cannot join the orbit clips. Try a recent Chrome or Edge browser.')
  }
  if (!document.createElement('video').canPlayType('video/mp4')) {
    throw new Error('This browser cannot play the generated MP4 clips. Try a recent Chrome or Edge browser.')
  }
  const views = ordered as CapturedFrame[]
  const clips: Blob[] = []
  for (let index = 0; index < views.length; index++) {
    const start = views[index]
    const end = views[(index + 1) % views.length]
    onStatus(`Generating ${start.angle} to ${end.angle} (${index + 1} of 4)…`)
    try {
      clips.push(await generateOrbitSegment(start, end, model, apiKey, (message) => onStatus(`${index + 1} of 4: ${message}`)))
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Unknown Gemini error.'
      throw new Error(`${start.angle} to ${end.angle} failed: ${detail}`)
    }
  }
  for (;;) {
    try {
      return await joinSegments(clips, onStatus)
    } catch (cause) {
      if (!(cause instanceof Error) || cause.message !== HIDDEN_JOIN) throw cause
      onStatus('Return to this tab to restart the smooth join; Gemini will not be called again…')
      await new Promise<void>((resolve) => {
        if (document.visibilityState === 'visible') { resolve(); return }
        const visible = () => {
          if (document.visibilityState !== 'visible') return
          document.removeEventListener('visibilitychange', visible)
          resolve()
        }
        document.addEventListener('visibilitychange', visible)
      })
    }
  }
}
