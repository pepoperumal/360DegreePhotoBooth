import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import {
  Aperture, ArrowDownToLine, Camera, Check, CircleAlert, CircleHelp,
  Clapperboard, Film, LoaderCircle, Play, Settings2,
  Sparkles, Timer, Unplug, Video,
} from 'lucide-react'
import { generateActionOrbitVideo, type CapturedFrame, type RecordedAction } from './gemini'

const ANGLES = [
  { name: 'Front', degree: '0°', number: '01' },
  { name: 'Right', degree: '90°', number: '02' },
  { name: 'Back', degree: '180°', number: '03' },
  { name: 'Left', degree: '270°', number: '04' },
] as const

const emptyFrames = (): (CapturedFrame | null)[] => [null, null, null, null]
const emptyStreams = (): (MediaStream | null)[] => ANGLES.map(() => null)
const MIN_CAMERAS = 4
const CAMERA_SIZE = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
const REFERENCE_CAMERA_SIZE = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15 } }
const RECORD_SECONDS = 10
const RECORD_TAIL_MS = 500
type Guest = { name: string; email: string; phone: string }
const TEST_GUEST: Guest = { name: 'Test Guest', email: 'test@example.com', phone: '+1 202 555 0100' }

function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop())
}

function App() {
  const [guest, setGuest] = useState<Guest | null>(null)
  const [guestDraft, setGuestDraft] = useState<Guest>({ name: '', email: '', phone: '' })
  const [guestEntryError, setGuestEntryError] = useState('')
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([])
  const [assignments, setAssignments] = useState<string[]>(['', '', '', ''])
  const [streams, setStreams] = useState(emptyStreams)
  const [frames, setFrames] = useState<(CapturedFrame | null)[]>(emptyFrames)
  const [recordedAction, setRecordedAction] = useState<RecordedAction | null>(null)
  const [recording, setRecording] = useState(false)
  const [recordRemaining, setRecordRemaining] = useState(RECORD_SECONDS)
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [model, setModel] = useState(import.meta.env.VITE_VIDEO_MODEL || 'gemini-omni-1.2-flash')
  const [videoUrl, setVideoUrl] = useState('')
  const [videoBlob, setVideoBlob] = useState<Blob | null>(null)
  const [share, setShare] = useState<{ url: string; qr: string; videoUrl: string; downloadUrl: string; directDownload: boolean; warning: string } | null>(null)
  const [shareError, setShareError] = useState('')
  const [sharing, setSharing] = useState(false)
  const videoExtension = 'mp4'
  const [capturedTime, setCapturedTime] = useState('')
  const [delaySeconds, setDelaySeconds] = useState('5')
  const [countdown, setCountdown] = useState<number | null>(null)
  const countdownTimer = useRef<number | null>(null)
  const recordingTimer = useRef<number | null>(null)
  const recordingStop = useRef<number | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const captureBusy = useRef(false)
  const recordingCanceled = useRef(false)
  const recordedActionUrl = useRef('')
  const streamsRef = useRef(emptyStreams())
  const mounted = useRef(false)
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([null, null, null, null])
  const videoUrlRef = useRef('')
  const liveCount = streams.filter(Boolean).length
  const connected = liveCount >= MIN_CAMERAS
  const captured = recordedAction !== null
  const apiKey = import.meta.env.VITE_GEMINI_API_KEY?.trim() || ''

  async function listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return []
    const cameras = (await navigator.mediaDevices.enumerateDevices())
      .filter((device) => device.kind === 'videoinput' && device.deviceId)
    const options = cameras.map((camera, index) => {
      const label = camera.label || `Camera ${index + 1}`
      const matches = cameras.filter((device) => device.label === label)
      return {
        deviceId: camera.deviceId,
        label: matches.length > 1 ? `${matches.indexOf(camera) + 1} · ${label}` : label,
      }
    })
    if (mounted.current) setDevices(options)
    return options
  }

  useEffect(() => {
    mounted.current = true
    void listDevices().catch(() => {})
    const changed = () => { void listDevices().catch(() => {}) }
    navigator.mediaDevices?.addEventListener?.('devicechange', changed)
    return () => {
      mounted.current = false
      navigator.mediaDevices?.removeEventListener?.('devicechange', changed)
      streamsRef.current.forEach(stopStream)
      if (countdownTimer.current !== null) window.clearInterval(countdownTimer.current)
      if (recordingTimer.current !== null) window.clearInterval(recordingTimer.current)
      if (recordingStop.current !== null) window.clearTimeout(recordingStop.current)
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
      if (recordedActionUrl.current) URL.revokeObjectURL(recordedActionUrl.current)
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    }
  }, [])

  useEffect(() => {
    streams.forEach((stream, index) => {
      const video = videoRefs.current[index]
      if (video && video.srcObject !== stream) video.srcObject = stream
    })
  }, [streams])

  function clearVideo() {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    videoUrlRef.current = ''
    setVideoUrl('')
    setVideoBlob(null)
    setShare(null)
    setShareError('')
  }

  function clearActionRecording() {
    if (recordedActionUrl.current) URL.revokeObjectURL(recordedActionUrl.current)
    recordedActionUrl.current = ''
    setRecordedAction(null)
    setFrames(emptyFrames())
    setCapturedTime('')
  }

  function disconnect() {
    cancelTimedCapture(false)
    streamsRef.current.forEach(stopStream)
    streamsRef.current = emptyStreams()
    setStreams(streamsRef.current)
    setStatus('Cameras disconnected')
  }

  async function connect() {
    cancelTimedCapture(false)
    setError('')
    setBusy(true)
    setStatus('Requesting camera access…')
    const live = emptyStreams()
    let permission: MediaStream | undefined
    try {
      const media = navigator.mediaDevices
      if (!media?.getUserMedia) {
        throw new Error('Camera access needs a secure browser context (localhost or HTTPS).')
      }

      let cameras = await listDevices()
      if (!mounted.current) return
      if (cameras.length < MIN_CAMERAS) {
        permission = await media.getUserMedia({ audio: false, video: REFERENCE_CAMERA_SIZE })
        if (!mounted.current) return
        // Temporary permission can limit the device list once the last stream stops.
        cameras = await listDevices()
      }
      if (!mounted.current) return
      if (cameras.length < MIN_CAMERAS) {
        throw new Error(`Your browser found ${cameras.length} cameras. Connect at least ${MIN_CAMERAS} cameras, then try again.`)
      }
      const availableIds = new Set(cameras.map((camera) => camera.deviceId))
      const selected = assignments.map((id) => availableIds.has(id) ? id : '')
      const assigned = selected.filter(Boolean)
      if (new Set(assigned).size !== assigned.length) {
        throw new Error('Assign a different camera to each selected angle.')
      }
      const used = new Set(assigned)
      const targetCount = Math.min(ANGLES.length, cameras.length)
      for (let index = 0; index < ANGLES.length; index++) {
        if (used.size >= targetCount) break
        if (!selected[index]) {
          const next = cameras.find((camera) => !used.has(camera.deviceId))
          selected[index] = next?.deviceId ?? ''
          if (next) used.add(next.deviceId)
        }
      }

      if (permission) {
        const permissionId = permission.getVideoTracks()[0]?.getSettings().deviceId
        const index = selected.findIndex((deviceId) => deviceId === permissionId)
        if (index >= 0) {
          await permission.getVideoTracks()[0]?.applyConstraints(index === 0 ? CAMERA_SIZE : REFERENCE_CAMERA_SIZE).catch(() => {})
          live[index] = permission
          permission = undefined
        }
      }

      setStatus(`Connecting ${used.size} cameras…`)
      for (const [index, deviceId] of selected.entries()) {
        if (!deviceId) continue
        try {
          live[index] ??= await media.getUserMedia({
            audio: false,
            video: { ...(index === 0 ? CAMERA_SIZE : REFERENCE_CAMERA_SIZE), deviceId: { exact: deviceId } },
          })
        } catch (cause) {
          if (cause instanceof DOMException && cause.name === 'NotAllowedError') throw cause
          const camera = cameras.find((device) => device.deviceId === deviceId)
          const detail = cause instanceof Error && cause.message ? ` (${cause.message})` : ''
          throw new Error(`Could not start the ${ANGLES[index].name} camera (${camera?.label ?? 'selected camera'})${detail}.`)
        }
        // Keep access alive until a selected camera is running.
        stopStream(permission)
        permission = undefined
        if (!mounted.current) return
      }

      streamsRef.current = live
      setStreams(live)
      setAssignments(selected)
      clearActionRecording()
      clearVideo()
      setStatus(`${used.size} cameras live · ready to capture`)
    } catch (cause) {
      if (mounted.current) {
        const denied = cause instanceof DOMException && cause.name === 'NotAllowedError'
        setError(denied
          ? 'Allow camera access for this site in your browser, then try again.'
          : cause instanceof Error ? cause.message : 'Could not connect cameras.')
        setStatus('')
      }
    } finally {
      stopStream(permission)
      if (streamsRef.current !== live) live.forEach(stopStream)
      if (mounted.current) setBusy(false)
    }
  }

  function selectCamera(index: number, deviceId: string) {
    if (assignments[index] === deviceId) return
    cancelTimedCapture(false)
    if (streamsRef.current.some(Boolean)) disconnect()
    setAssignments((current) => {
      const previous = current[index]
      const assignedAt = current.findIndex((value, position) => position !== index && value === deviceId)
      return current.map((value, position) => {
        if (position === index) return deviceId
        if (position === assignedAt) return previous
        return value
      })
    })
    clearActionRecording()
    clearVideo()
    setError('')
  }

  async function restoreCameras() {
    const restored = [...streamsRef.current]
    const failures: string[] = []
    for (let index = 0; index < ANGLES.length; index++) {
      if (restored[index]?.getVideoTracks()[0]?.readyState === 'live') continue
      const deviceId = assignments[index]
      if (!deviceId) {
        failures.push(ANGLES[index].name)
        continue
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { ...(index === 0 ? CAMERA_SIZE : REFERENCE_CAMERA_SIZE), deviceId: { exact: deviceId } },
        })
        if (!mounted.current) {
          stopStream(stream)
          return
        }
        restored[index] = stream
        streamsRef.current = [...restored]
        setStreams(streamsRef.current)
      } catch {
        failures.push(ANGLES[index].name)
      }
    }
    if (failures.length) throw new Error(`Could not restore ${failures.join(', ')} camera views. Reconnect cameras before recording again.`)
  }

  async function waitForFrontFrames(video: HTMLVideoElement) {
    await video.play()
    if (!video.requestVideoFrameCallback) {
      await new Promise((resolve) => window.setTimeout(resolve, 350))
      return
    }
    await new Promise<void>((resolve, reject) => {
      let framesSeen = 0
      let callbackId = 0
      const timeout = window.setTimeout(() => {
        video.cancelVideoFrameCallback(callbackId)
        reject(new Error('The Front camera did not deliver video frames. Reconnect it and try again.'))
      }, 4000)
      const onFrame = () => {
        framesSeen++
        if (framesSeen === 2) {
          window.clearTimeout(timeout)
          resolve()
        } else {
          callbackId = video.requestVideoFrameCallback(onFrame)
        }
      }
      callbackId = video.requestVideoFrameCallback(onFrame)
    })
  }

  async function record() {
    if (captureBusy.current || recording || recorderRef.current) return
    captureBusy.current = true
    recordingCanceled.current = false
    setBusy(true)
    setError('')
    let finalStatus = ''
    let camerasReleased = false
    try {
      if (!connected) throw new Error(`Connect all ${MIN_CAMERAS} cameras first.`)
      if (!window.MediaRecorder) {
        throw new Error('This browser cannot record the camera. Use a current Chrome or Edge browser.')
      }
      const videos = videoRefs.current
      videos.forEach((video, index) => {
        if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) {
          throw new Error(`${ANGLES[index].name} camera does not have a frame yet. Try again in a moment.`)
        }
      })
      const referenceCapturedAt = Date.now()
      const nextFrames = videos.map((video, index) => {
        const canvas = document.createElement('canvas')
        canvas.width = video!.videoWidth
        canvas.height = video!.videoHeight
        canvas.getContext('2d')!.drawImage(video!, 0, 0)
        return { dataUrl: index === 0 ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.96), capturedAt: referenceCapturedAt, angle: ANGLES[index].name }
      })
      clearActionRecording()
      clearVideo()
      setFrames(nextFrames)

      const frontDeviceId = assignments[0] || streamsRef.current[0]?.getVideoTracks()[0]?.getSettings().deviceId
      if (!frontDeviceId) throw new Error('The Front camera is offline. Reconnect the cameras and try again.')
      setStatus('Preparing the Front camera for smooth recording...')
      streamsRef.current.forEach(stopStream)
      camerasReleased = true
      streamsRef.current = emptyStreams()
      setStreams(streamsRef.current)
      const frontStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { ...CAMERA_SIZE, deviceId: { exact: frontDeviceId } },
      })
      if (!mounted.current) {
        stopStream(frontStream)
        return
      }
      streamsRef.current = [frontStream, null, null, null]
      setStreams(streamsRef.current)
      const frontVideo = videoRefs.current[0]
      if (!frontVideo) throw new Error('The Front camera preview is unavailable. Try again.')
      frontVideo.srcObject = frontStream
      await waitForFrontFrames(frontVideo)
      const frontTrack = frontStream.getVideoTracks()[0]
      if (frontTrack.readyState !== 'live') throw new Error('The Front camera stopped before recording. Reconnect it and try again.')
      const frameRate = frontTrack.getSettings().frameRate
      if (frameRate && frameRate < 23.5) {
        throw new Error(`The Front camera is running at ${Math.round(frameRate)} fps. Choose a 30 fps camera mode or improve camera bandwidth before recording.`)
      }
      const mimeType = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9']
        .find((type) => MediaRecorder.isTypeSupported(type))
      if (!mimeType) throw new Error('This browser cannot record WebM or MP4 video.')
      const recorder = new MediaRecorder(frontStream, { mimeType, videoBitsPerSecond: 2_500_000 })
      recorderRef.current = recorder
      const chunks: Blob[] = []
      let startedAt = 0
      let recordedAt = 0
      const finished = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
        recorder.onerror = () => reject(new Error('The browser could not finish recording.'))
        recorder.onstart = () => {
          startedAt = performance.now()
          recordedAt = Date.now()
          const deadline = startedAt + RECORD_SECONDS * 1000
          setRecording(true)
          setBusy(false)
          setRecordRemaining(RECORD_SECONDS)
          setStatus('Recording the action directly from the Front camera...')
          recordingTimer.current = window.setInterval(() => {
            setRecordRemaining(Math.max(0, Math.ceil((deadline - performance.now()) / 1000)))
          }, 200)
          recordingStop.current = window.setTimeout(() => {
            if (recorder.state === 'recording') recorder.stop()
          }, RECORD_SECONDS * 1000 + RECORD_TAIL_MS)
        }
      })
      recorder.start(1000)
      const blob = await finished
      if (!recordingCanceled.current && mounted.current) {
        if (!blob.size) throw new Error('The recording was empty. Try again.')
        if (!startedAt || performance.now() - startedAt < RECORD_SECONDS * 1000) {
          throw new Error('The recording stopped before 10 seconds. Check the Front camera and record again.')
        }
        if (frontTrack.readyState !== 'live') throw new Error('The Front camera disconnected during recording. Record again.')
        const url = URL.createObjectURL(blob)
        recordedActionUrl.current = url
        setRecordedAction({ blob, url, mimeType, recordedAt })
        setCapturedTime(new Date(recordedAt).toLocaleTimeString())
        finalStatus = '10-second action recorded · review and generate'
      }
      if (recordingCanceled.current) finalStatus = 'Recording canceled'
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Recording failed.')
      finalStatus = 'Recording stopped'
    } finally {
      if (mounted.current) setBusy(true)
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
      if (recordingTimer.current !== null) window.clearInterval(recordingTimer.current)
      if (recordingStop.current !== null) window.clearTimeout(recordingStop.current)
      recordingTimer.current = null
      recordingStop.current = null
      recorderRef.current = null
      if (mounted.current) {
        setRecording(false)
        if (camerasReleased) {
          setStatus('Restoring camera views...')
          try { await restoreCameras() } catch (cause) {
            const message = cause instanceof Error ? cause.message : 'Could not restore camera views.'
            setError((current) => current ? `${current} ${message}` : message)
          }
        }
        if (mounted.current) {
          if (finalStatus) setStatus(finalStatus)
          setBusy(false)
        }
      }
      captureBusy.current = false
    }
  }

  function cancelRecording() {
    recordingCanceled.current = true
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
    setStatus('Recording canceled')
  }

  function cancelTimedCapture(announce = true) {
    if (countdownTimer.current !== null) window.clearInterval(countdownTimer.current)
    countdownTimer.current = null
    setCountdown(null)
    if (announce) setStatus('Timed capture canceled')
  }

  function startTimedCapture() {
    const seconds = Number(delaySeconds)
    if (!Number.isSafeInteger(seconds) || seconds < 1) {
      setError('Enter a whole number of seconds greater than zero.')
      return
    }
    if (!connected || busy || generating || recording || countdownTimer.current !== null) return
    setError('')
    setCountdown(seconds)
    setStatus(`Recording starts in ${seconds} second${seconds === 1 ? '' : 's'}...`)
    const deadline = Date.now() + seconds * 1000
    countdownTimer.current = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      if (remaining === 0) {
        cancelTimedCapture(false)
        void record()
      } else {
        setCountdown(remaining)
      }
    }, 100)
  }

  async function generate() {
    if (busy || !guest || !recordedAction || frames.some((frame) => !frame) || !apiKey || !model.trim()) return
    setGenerating(true)
    setError('')
    clearVideo()
    setStatus('Preparing your video…')
    try {
      const selectedFrames = frames.filter((frame): frame is CapturedFrame => frame !== null)
      const { blob, smoothingWarning } = await generateActionOrbitVideo(recordedAction, selectedFrames, model.trim(), apiKey, setStatus)
      const url = URL.createObjectURL(blob)
      videoUrlRef.current = url
      setVideoUrl(url)
      setVideoBlob(blob)
      if (smoothingWarning) setError(smoothingWarning)
      await publishVideo(blob)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Video generation failed.')
      setStatus('Generation stopped')
    } finally {
      setGenerating(false)
    }
  }

  async function publishVideo(blob: Blob) {
    if (!guest) return
    setSharing(true)
    setShareError('')
    setStatus('Saving video to Supabase...')
    try {
      const response = await fetch('/api/share', {
        method: 'POST',
        headers: {
          'Content-Type': 'video/mp4',
          'X-Guest-Name': encodeURIComponent(guest.name),
          'X-Guest-Email': encodeURIComponent(guest.email),
          'X-Guest-Phone': encodeURIComponent(guest.phone),
        },
        body: blob,
      })
      const result = await response.json().catch(() => {
        throw new Error('Sharing needs the booth server. Rebuild, then run npm run serve.')
      })
      if (!response.ok || typeof result.shareUrl !== 'string' || typeof result.videoUrl !== 'string' || typeof result.downloadUrl !== 'string') {
        throw new Error(result.error || 'Could not create a share link.')
      }
      const qr = await QRCode.toDataURL(result.shareUrl, { width: 260, margin: 2, errorCorrectionLevel: 'M' })
      const warning = typeof result.warning === 'string' ? result.warning : ''
      setShare({ url: result.shareUrl, qr, videoUrl: result.videoUrl, downloadUrl: result.downloadUrl, directDownload: Boolean(result.directDownload), warning })
      setStatus(warning ? 'QR ready; guest details were not saved' : 'Your video and QR code are ready')
    } catch (cause) {
      setShareError(cause instanceof Error ? cause.message : 'Could not share this video.')
      setStatus('Video ready; sharing needs attention')
    } finally {
      setSharing(false)
    }
  }

  function startNewGuest() {
    if (busy || generating || recording || sharing || countdown !== null) return
    disconnect()
    clearActionRecording()
    clearVideo()
    setGuest(null)
    setGuestDraft({ name: '', email: '', phone: '' })
    setGuestEntryError('')
    setError('')
    setStatus('')
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><Aperture size={21} strokeWidth={2.5} /></span><span>orbit<span className="brand-light">studio</span></span></div>
        <div className="topbar-right"><span className="topbar-label">360° VIDEO BOOTH</span><span className="topbar-separator" /><span className="version">STUDIO / 01</span></div>
      </header>

      {!guest && <main className="guest-entry">
        <form className="guest-form" onSubmit={(event) => {
          event.preventDefault()
          const details = { name: guestDraft.name.trim(), email: guestDraft.email.trim(), phone: guestDraft.phone.trim() }
          const phoneDigits = details.phone.replace(/\D/g, '')
          if (!details.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email) || !/^[+0-9 ()-]{7,32}$/.test(details.phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
            setGuestEntryError('Enter your name, a valid email address, and a phone number.')
            return
          }
          setGuest(details)
          setGuestEntryError('')
          setError('')
        }}>
          <div className="section-kicker">01 / BEFORE WE BEGIN</div>
          <h1>Step into the studio.</h1>
          <p>Enter your details before recording. We will tell you if your details could not be saved with the finished video.</p>
          <label htmlFor="guest-name">Full name</label>
          <input id="guest-name" name="name" autoComplete="name" required maxLength={100} value={guestDraft.name} onChange={(event) => setGuestDraft({ ...guestDraft, name: event.target.value })} placeholder="Your full name" />
          <label htmlFor="guest-email">Email address</label>
          <input id="guest-email" name="email" type="email" autoComplete="email" required maxLength={254} value={guestDraft.email} onChange={(event) => setGuestDraft({ ...guestDraft, email: event.target.value })} placeholder="you@example.com" />
          <label htmlFor="guest-phone">Phone number</label>
          <input id="guest-phone" name="phone" type="tel" autoComplete="tel" inputMode="tel" required pattern="[+0-9 ()-]{7,32}" title="Use 7 to 32 characters: digits, spaces, +, brackets, or hyphens." value={guestDraft.phone} onChange={(event) => setGuestDraft({ ...guestDraft, phone: event.target.value })} placeholder="+1 555 123 4567" />
          {guestEntryError && <p className="guest-entry-error" role="alert">{guestEntryError}</p>}
          <button className="button button-generate" type="submit">Continue to cameras <span className="button-arrow">↗</span></button>
          <button className="button button-outline guest-test-button" type="button" onClick={() => {
            setGuest(TEST_GUEST)
            setGuestEntryError('')
            setError('')
          }}>Continue as test guest</button>
          <small className="guest-test-note">One click, no details needed. Test videos are saved under test@example.com.</small>
        </form>
      </main>}
      <main hidden={!guest}>
        <div className="guest-session-bar"><span>Creating a video for <strong>{guest?.name}</strong></span><button type="button" onClick={startNewGuest} disabled={busy || generating || recording || sharing || countdown !== null}>Start new guest</button></div>
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> THE MULTI-CAMERA STUDIO</div>
            <h1>Every angle.<br /><em>One moment.</em></h1>
            <p>Connect four cameras, record a 10-second action from the Front camera, and turn it into a 360° orbit video using the other views as references.</p>
            <div className="hero-pills"><span><span className="mini-dot" /> 4 synchronized views</span><span><Sparkles size={14} /> AI video generation</span></div>
          </div>
          <div className="orbit-art" aria-hidden="true">
            <div className="orbit-ring orbit-ring-outer" /><div className="orbit-ring orbit-ring-inner" />
            <span className="orbit-node orbit-top">01</span><span className="orbit-node orbit-right">02</span><span className="orbit-node orbit-bottom">03</span><span className="orbit-node orbit-left">04</span>
            <div className="orbit-center"><Aperture size={72} strokeWidth={1} /><span>360°</span></div>
            <div className="orbit-caption">ONE SUBJECT · FOUR PERSPECTIVES</div>
          </div>
        </section>

        <section className="workspace">
          <div className="section-heading"><div><div className="section-kicker">01 / THE SETUP</div><h2>Camera grid</h2><p>Assign a different camera to Front, Right, Back, and Left, then click Connect cameras.</p></div><div className={`live-badge ${connected ? 'is-live' : ''}`}><span />{connected ? `${liveCount} CAMERAS LIVE` : 'CAMERAS OFFLINE'}</div></div>
          <div className="camera-grid">
            {ANGLES.map((angle, index) => (
              <article className="camera-card" key={angle.name}>
                <div className="camera-viewport">
                  <video ref={(element) => { videoRefs.current[index] = element }} autoPlay playsInline muted />
                  {!streams[index] && <div className="camera-empty"><div className="camera-empty-ring"><Camera size={27} strokeWidth={1.5} /></div><span>{connected && !assignments[index] ? 'ANGLE UNASSIGNED' : 'NO SIGNAL'}</span></div>}
                  <span className="camera-index">CAM {angle.number}</span>
                  {streams[index] && <span className="feed-live"><span /> LIVE</span>}
                </div>
                <div className="camera-meta"><div className="angle-label"><span className="angle-dot" /><strong>{angle.name}</strong><span>{angle.degree}</span></div><select aria-label={`${angle.name} camera`} value={assignments[index]} onChange={(event) => selectCamera(index, event.target.value)} disabled={busy || generating || recording}><option value="">Select camera</option>{devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}</select></div>
              </article>
            ))}
          </div>
          <div className="camera-actions"><div className="helper" aria-live="polite"><CircleHelp size={16} /><span>{devices.length ? `${devices.length} camera${devices.length === 1 ? '' : 's'} detected. Choose any camera for an angle; choosing one already assigned swaps the angles.` : 'Connect cameras and allow browser access to detect your devices.'}</span></div><button className={`button button-outline ${connected ? 'disconnect-button' : ''}`} onClick={connected ? disconnect : connect} disabled={busy || generating || recording}>{busy ? <LoaderCircle className="spin" size={17} /> : connected ? <Unplug size={17} /> : <Video size={17} />}{busy ? 'Connecting…' : connected ? 'Disconnect cameras' : 'Connect cameras'}</button></div>
        </section>

        <section className="workspace capture-workspace">
          <div className="section-heading"><div><div className="section-kicker">02 / THE MOMENT</div><h2>Record your action</h2><p>Record 10 seconds directly from the Front camera. The other three cameras supply still references. Wait for the recording countdown before starting your action.</p></div><div className="capture-controls"><button className="button button-primary" onClick={recording ? cancelRecording : () => void record()} disabled={(!connected && !recording) || (busy && !recording) || generating || countdown !== null}><Video size={18} />{recording ? 'Cancel recording' : captured ? 'Record again' : 'Record 10 seconds'}</button><div className="timer-controls"><label htmlFor="capture-delay">Delay</label><input id="capture-delay" type="number" min="1" step="1" value={delaySeconds} onChange={(event) => setDelaySeconds(event.target.value)} disabled={countdown !== null || recording} aria-label="Recording start delay in seconds" /><span>sec</span><button className="button button-outline" onClick={countdown !== null ? () => cancelTimedCapture() : startTimedCapture} disabled={!connected || busy || generating || recording}><Timer size={17} />{countdown !== null ? 'Cancel timer' : 'Record with timer'}</button></div></div></div>
          {countdown !== null && <div className="countdown-banner" role="status" aria-live="polite"><strong>{countdown}</strong><span>Get ready. The Front camera will start recording.</span></div>}
          {recording && <div className="countdown-banner" role="status" aria-live="polite"><strong>{recordRemaining}</strong><span>{recordRemaining ? 'Recording now. Keep doing your action until the timer reaches zero.' : 'Finishing the recording...'}</span></div>}
          {!captured && <div className="capture-grid">{ANGLES.map((angle, index) => <div className="capture-tile" key={angle.name}><div className="capture-placeholder"><span className="capture-crosshair">+</span><span>{connected && !streams[index] ? 'ANGLE NOT ASSIGNED' : recording ? 'RECORDING' : 'AWAITING RECORDING'}</span></div><div className="capture-bottom"><span>{angle.number} / {angle.name.toUpperCase()}</span><span>—</span></div></div>)}</div>}
          {recordedAction && <div className="recorded-action"><video src={recordedAction.url} controls playsInline muted /><div><h3>Your 10-second Front recording</h3><p>One full-frame view; the other cameras supplied angle references.</p><p>Review the action, then generate the orbit. The person stays facing Front while the virtual camera circles Front → Right → Back → Left → Front.</p><a href={recordedAction.url} download={`orbit-front-camera-source.${recordedAction.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'}`}><ArrowDownToLine size={16} /> Save source recording</a></div></div>}
          {captured && <div className="captured-note"><Check size={15} />Recorded at {capturedTime}. Review the full clip before generating.</div>}
        </section>

        <section className="generation-section">
          <div className="generation-header"><div><div className="section-kicker">03 / THE RESULT</div><h2>Make it move<span className="title-spark">✳</span></h2><p>Create an AI orbit while the recorded action plays. Gemini may still change motion, the face, pose, logos, or objects.</p></div><div className="generation-symbol"><Clapperboard size={30} strokeWidth={1.4} /></div></div>
          <div className="generation-body"><div className="model-control"><label htmlFor="model"><Settings2 size={15} /> VIDEO MODEL</label><input id="model" value={model} onChange={(event) => setModel(event.target.value)} placeholder="gemini-omni-1.2-flash" spellCheck={false} disabled={generating} /><small>Enter the model ID you want to use. Default: Gemini Omni 1.2 Flash.</small></div><div className="key-status"><div className={`key-icon ${apiKey ? 'ready' : ''}`}>{apiKey ? <Check size={17} /> : <CircleAlert size={17} />}</div><div><strong>{apiKey ? 'API key present' : 'API key needed'}</strong><span>{apiKey ? 'Gemini checks this key when you generate' : 'Add VITE_GEMINI_API_KEY to your .env file'}</span></div></div></div>
          <div className="generate-actions"><button className="button button-generate" onClick={generate} disabled={!captured || !apiKey || !model.trim() || busy || generating || recording || countdown !== null}>{generating ? <LoaderCircle className="spin" size={19} /> : <Sparkles size={19} />}{generating ? 'Creating your video…' : 'Generate action 360 orbit'}<span className="button-arrow">↗</span></button><span>Uploads the recording to Gemini; generation may take a few minutes.</span></div>
          {videoUrl && <div className="result">
            <div className="result-title"><div><span className="result-dot" /> YOUR VIDEO IS READY</div><a className="download-link" href={videoUrl} download={`orbit-video.${videoExtension}`}><ArrowDownToLine size={16} /> Download {videoExtension.toUpperCase()}</a></div>
            <div className="video-wrap"><video src={videoUrl} controls playsInline /><div className="video-side"><div className="video-side-icon"><Play size={20} fill="currentColor" /></div><h3>Your action<br />from every side.</h3><p>Gemini generated an orbit from the four-camera action recording.</p><div className="video-side-footer"><Film size={15} /> AI ORBIT / {videoExtension.toUpperCase()}</div></div></div>
            <div className="share-card">
              <div><h3>Take your video with you</h3><p>{share?.directDownload ? 'Scan this QR code to download your video from anywhere.' : 'Scan this QR code to watch and download your video from anywhere.'}</p></div>
              {sharing && <span className="share-progress"><LoaderCircle className="spin" size={18} /> Saving and creating QR code...</span>}
              {share && <div className="share-ready"><img src={share.qr} alt={share.directDownload ? 'QR code to download your video' : 'QR code linking to your video page'} /><div><div className="share-links"><a href={share.videoUrl} target="_blank" rel="noreferrer">Watch video</a><a href={share.downloadUrl}>Download video</a><a href={share.qr} download="orbit-video-qr.png">Save QR code</a></div><small>{share.directDownload ? 'This QR code starts a direct download. Add a public share page URL later to show a watch-and-download page instead.' : 'The QR code opens your watch-and-download page.'} The links work while the video remains in your public Supabase bucket.</small></div></div>}
              {share?.warning && <p className="share-warning" role="alert">{share.warning}</p>}
              {shareError && <div className="share-error"><span>{shareError}</span><button className="button button-outline" onClick={() => videoBlob && void publishVideo(videoBlob)} disabled={sharing || !videoBlob}>Retry sharing</button></div>}
            </div>
          </div>}
        </section>

        {(status || error) && <div className={`status-toast ${error ? 'status-error' : ''}`} role={error ? 'alert' : 'status'}>{error ? <CircleAlert size={17} /> : generating || busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{error || status}</div>}
      </main>
      <footer><span><Aperture size={17} /> ORBIT STUDIO</span><span>MULTIPLE ANGLES. ONE SEAMLESS STORY.</span><span>MADE FOR THE MOMENT © 2026</span></footer>
    </div>
  )
}

export default App
