import { useEffect, useRef, useState } from 'react'
import {
  Aperture, ArrowDownToLine, Camera, Check, CircleAlert, CircleHelp,
  Clapperboard, Film, LoaderCircle, Play, Settings2,
  Sparkles, Timer, Unplug, Video,
} from 'lucide-react'
import { generateOrbitVideo, type CapturedFrame } from './gemini'

const ANGLES = [
  { name: 'Front', degree: '0°', number: '01' },
  { name: 'Right', degree: '90°', number: '02' },
  { name: 'Back', degree: '180°', number: '03' },
  { name: 'Left', degree: '270°', number: '04' },
] as const

const emptyFrames = (): (CapturedFrame | null)[] => [null, null, null, null]
const emptyStreams = (): (MediaStream | null)[] => ANGLES.map(() => null)
const MIN_CAMERAS = 4
const CAMERA_SIZE = { width: { ideal: 1280 }, height: { ideal: 720 } }

function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop())
}

function App() {
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([])
  const [assignments, setAssignments] = useState<string[]>(['', '', '', ''])
  const [streams, setStreams] = useState(emptyStreams)
  const [frames, setFrames] = useState<(CapturedFrame | null)[]>(emptyFrames)
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [model, setModel] = useState(import.meta.env.VITE_VIDEO_MODEL || 'gemini-omni-1.2-flash')
  const [videoUrl, setVideoUrl] = useState('')
  const videoExtension = 'mp4'
  const [capturedTime, setCapturedTime] = useState('')
  const [delaySeconds, setDelaySeconds] = useState('5')
  const [countdown, setCountdown] = useState<number | null>(null)
  const countdownTimer = useRef<number | null>(null)
  const streamsRef = useRef(emptyStreams())
  const mounted = useRef(false)
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([null, null, null, null])
  const videoUrlRef = useRef('')
  const liveCount = streams.filter(Boolean).length
  const capturedCount = frames.filter(Boolean).length
  const connected = liveCount >= MIN_CAMERAS
  const captured = capturedCount >= MIN_CAMERAS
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
        permission = await media.getUserMedia({ audio: false, video: CAMERA_SIZE })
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
            video: { ...CAMERA_SIZE, deviceId: { exact: deviceId } },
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
      setFrames(emptyFrames())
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
    cancelTimedCapture(false)
    if (streamsRef.current.some(Boolean)) disconnect()
    setAssignments((current) => current.map((value, position) => position === index ? deviceId : value))
    setFrames(emptyFrames())
    clearVideo()
    setError('')
  }

  function capture() {
    setError('')
    try {
      if (!connected) throw new Error(`Connect at least ${MIN_CAMERAS} cameras first.`)
      const capturedAt = Date.now()
      // Draw all current video frames synchronously within the same click handler.
      const next = videoRefs.current.map((video, index) => {
        if (!streams[index]) return null
        if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) {
          throw new Error(`${ANGLES[index].name} camera does not have a frame yet. Try again in a moment.`)
        }
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
        return { dataUrl: index === 0 ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.96), capturedAt, angle: ANGLES[index].name }
      })
      setFrames(next)
      clearVideo()
      setCapturedTime(new Date(capturedAt).toLocaleTimeString())
      setStatus(`${liveCount} angles captured · review and generate`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Capture failed.')
    }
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
    if (!connected || busy || generating || countdownTimer.current !== null) return
    setError('')
    setCountdown(seconds)
    setStatus(`Capturing all four cameras in ${seconds} second${seconds === 1 ? '' : 's'}...`)
    const deadline = Date.now() + seconds * 1000
    countdownTimer.current = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      if (remaining === 0) {
        cancelTimedCapture(false)
        capture()
      } else {
        setCountdown(remaining)
      }
    }, 100)
  }

  async function generate() {
    if (!captured || !apiKey || !model.trim()) return
    setGenerating(true)
    setError('')
    clearVideo()
    setStatus('Preparing your video…')
    try {
      const selectedFrames = frames.filter((frame): frame is CapturedFrame => frame !== null)
      const { blob } = await generateOrbitVideo(selectedFrames, model.trim(), apiKey, setStatus)
      const url = URL.createObjectURL(blob)
      videoUrlRef.current = url
      setVideoUrl(url)
      setStatus('Your continuous 360 orbit video is ready')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Video generation failed.')
      setStatus('Generation stopped')
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><Aperture size={21} strokeWidth={2.5} /></span><span>orbit<span className="brand-light">studio</span></span></div>
        <div className="topbar-right"><span className="topbar-label">360° VIDEO BOOTH</span><span className="topbar-separator" /><span className="version">STUDIO / 01</span></div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> THE MULTI-CAMERA STUDIO</div>
            <h1>Every angle.<br /><em>One moment.</em></h1>
            <p>Connect four cameras, capture a person from every side, and turn the views into a 360° orbit video.</p>
            <div className="hero-pills"><span><span className="mini-dot" /> 3–4 camera views</span><span><Sparkles size={14} /> AI video generation</span></div>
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
                <div className="camera-meta"><div className="angle-label"><span className="angle-dot" /><strong>{angle.name}</strong><span>{angle.degree}</span></div><select aria-label={`${angle.name} camera`} value={assignments[index]} onChange={(event) => selectCamera(index, event.target.value)} disabled={busy || generating}><option value="">Select camera</option>{devices.map((device) => <option key={device.deviceId} value={device.deviceId} disabled={assignments.some((id, position) => position !== index && id === device.deviceId)}>{device.label}</option>)}</select></div>
              </article>
            ))}
          </div>
          <div className="camera-actions"><div className="helper" aria-live="polite"><CircleHelp size={16} /><span>{devices.length ? `${devices.length} camera${devices.length === 1 ? '' : 's'} detected. Connect all four, with a different device for each angle.` : 'Connect cameras and allow browser access to detect your devices.'}</span></div><button className={`button button-outline ${connected ? 'disconnect-button' : ''}`} onClick={connected ? disconnect : connect} disabled={busy || generating}>{busy ? <LoaderCircle className="spin" size={17} /> : connected ? <Unplug size={17} /> : <Video size={17} />}{busy ? 'Connecting…' : connected ? 'Disconnect cameras' : 'Connect cameras'}</button></div>
        </section>

        <section className="workspace capture-workspace">
          <div className="section-heading"><div><div className="section-kicker">02 / THE MOMENT</div><h2>Capture your angles</h2><p>Take all four photos now or give yourself time to get into position.</p></div><div className="capture-controls"><button className="button button-primary" onClick={capture} disabled={!connected || busy || generating || countdown !== null}><Aperture size={18} />{captured ? 'Retake now' : 'Capture now'}</button><div className="timer-controls"><label htmlFor="capture-delay">Delay</label><input id="capture-delay" type="number" min="1" step="1" value={delaySeconds} onChange={(event) => setDelaySeconds(event.target.value)} disabled={countdown !== null} aria-label="Capture delay in seconds" /><span>sec</span><button className="button button-outline" onClick={countdown !== null ? () => cancelTimedCapture() : startTimedCapture} disabled={!connected || busy || generating}><Timer size={17} />{countdown !== null ? 'Cancel timer' : 'Capture with timer'}</button></div></div></div>
          {countdown !== null && <div className="countdown-banner" role="status" aria-live="polite"><strong>{countdown}</strong><span>Get ready. All four cameras will capture together.</span></div>}
          <div className="capture-grid">{ANGLES.map((angle, index) => <div className={`capture-tile ${frames[index] ? 'has-frame' : ''}`} key={angle.name}>{frames[index] ? <img src={frames[index]!.dataUrl} alt={`${angle.name} angle captured`} /> : <div className="capture-placeholder"><span className="capture-crosshair">+</span><span>{connected && !streams[index] ? 'ANGLE NOT ASSIGNED' : 'AWAITING CAPTURE'}</span></div>}<div className="capture-bottom"><span>{angle.number} / {angle.name.toUpperCase()}</span>{frames[index] ? <Check size={16} /> : <span>—</span>}</div></div>)}</div>
          {captured && <div className="captured-note"><Check size={15} />Captured together at {capturedTime}. Review the images before generating.</div>}
          {captured && <div className="source-downloads"><span>Save the original views for comparison:</span>{frames.map((frame, index) => frame && <a key={ANGLES[index].name} href={frame.dataUrl} download={`orbit-${ANGLES[index].name.toLowerCase()}.${index === 0 ? 'png' : 'jpg'}`}>{ANGLES[index].name} {index === 0 ? 'PNG' : 'JPG'}</a>)}</div>}
        </section>

        <section className="generation-section">
          <div className="generation-header"><div><div className="section-kicker">03 / THE RESULT</div><h2>Make it move<span className="title-spark">✳</span></h2><p>Create a continuous AI orbit from the camera views. Gemini generates new frames and may change the face, pose, position, logos, or objects.</p></div><div className="generation-symbol"><Clapperboard size={30} strokeWidth={1.4} /></div></div>
          <div className="generation-body"><div className="model-control"><label htmlFor="model"><Settings2 size={15} /> VIDEO MODEL</label><input id="model" value={model} onChange={(event) => setModel(event.target.value)} placeholder="gemini-omni-1.2-flash" spellCheck={false} disabled={generating} /><small>Enter the model ID you want to use. Default: Gemini Omni 1.2 Flash.</small></div><div className="key-status"><div className={`key-icon ${apiKey ? 'ready' : ''}`}>{apiKey ? <Check size={17} /> : <CircleAlert size={17} />}</div><div><strong>{apiKey ? 'API key present' : 'API key needed'}</strong><span>{apiKey ? 'Gemini checks this key when you generate' : 'Add VITE_GEMINI_API_KEY to your .env file'}</span></div></div></div>
          <div className="generate-actions"><button className="button button-generate" onClick={generate} disabled={!captured || !apiKey || !model.trim() || generating || countdown !== null}>{generating ? <LoaderCircle className="spin" size={19} /> : <Sparkles size={19} />}{generating ? 'Creating your video…' : 'Generate continuous 360 orbit'}<span className="button-arrow">↗</span></button><span>One Gemini request; generation may take a few minutes.</span></div>
          {videoUrl && <div className="result"><div className="result-title"><div><span className="result-dot" /> YOUR VIDEO IS READY</div><a className="download-link" href={videoUrl} download={`orbit-video.${videoExtension}`}><ArrowDownToLine size={16} /> Download {videoExtension.toUpperCase()}</a></div><div className="video-wrap"><video src={videoUrl} controls playsInline /><div className="video-side"><div className="video-side-icon"><Play size={20} fill="currentColor" /></div><h3>A moment<br />from every side.</h3><p>Gemini generated one continuous orbit from your camera references.</p><div className="video-side-footer"><Film size={15} /> AI ORBIT / {videoExtension.toUpperCase()}</div></div></div></div>}
        </section>

        {(status || error) && <div className={`status-toast ${error ? 'status-error' : ''}`} role={error ? 'alert' : 'status'}>{error ? <CircleAlert size={17} /> : generating || busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{error || status}</div>}
      </main>
      <footer><span><Aperture size={17} /> ORBIT STUDIO</span><span>MULTIPLE ANGLES. ONE SEAMLESS STORY.</span><span>MADE FOR THE MOMENT © 2026</span></footer>
    </div>
  )
}

export default App
