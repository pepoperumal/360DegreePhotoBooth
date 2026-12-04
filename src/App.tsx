import { useEffect, useRef, useState } from 'react'
import {
  Aperture, ArrowDownToLine, Camera, Check, CircleAlert, CircleHelp,
  Clapperboard, Film, LoaderCircle, Play, Settings2,
  Sparkles, Unplug, Video,
} from 'lucide-react'
import { correctOrbitVideo, generateOrbitVideo, refineFaceVideo, type CapturedFrame } from './gemini'
import { generateGuidedOrbit } from './guidedOrbit'
import { makePhotoOrbit, type PhotoOrbitResult } from './photoOrbit'

const ANGLES = [
  { name: 'Front', degree: '0°', number: '01' },
  { name: 'Right', degree: '90°', number: '02' },
  { name: 'Back', degree: '180°', number: '03' },
  { name: 'Left', degree: '270°', number: '04' },
] as const

const emptyFrames = (): (CapturedFrame | null)[] => [null, null, null, null]
const emptyStreams = (): (MediaStream | null)[] => ANGLES.map(() => null)
const MIN_CAMERAS = 3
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
  const [outputMode, setOutputMode] = useState<'exact' | 'ai' | 'guided'>('guided')
  const [videoUrl, setVideoUrl] = useState('')
  const [originalVideoUrl, setOriginalVideoUrl] = useState('')
  const [interactionId, setInteractionId] = useState('')
  const [videoExtension, setVideoExtension] = useState<'mp4' | 'webm'>('mp4')
  const [capturedTime, setCapturedTime] = useState('')
  const [faceReference, setFaceReference] = useState('')
  const [faceSource, setFaceSource] = useState('')
  const [faceZoom, setFaceZoom] = useState(1)
  const [faceX, setFaceX] = useState(50)
  const [faceY, setFaceY] = useState(30)
  const [facePhotoLoading, setFacePhotoLoading] = useState(false)
  const streamsRef = useRef(emptyStreams())
  const mounted = useRef(false)
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([null, null, null, null])
  const videoUrlRef = useRef('')
  const originalVideoUrlRef = useRef('')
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
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
      if (originalVideoUrlRef.current) URL.revokeObjectURL(originalVideoUrlRef.current)
    }
  }, [])

  useEffect(() => {
    streams.forEach((stream, index) => {
      const video = videoRefs.current[index]
      if (video && video.srcObject !== stream) video.srcObject = stream
    })
  }, [streams])

  useEffect(() => {
    if (!faceSource) return
    let cancelled = false
    const image = new Image()
    image.src = faceSource
    void image.decode().then(() => {
      if (cancelled) return
      const size = Math.min(image.naturalWidth, image.naturalHeight) / faceZoom
      const left = (image.naturalWidth - size) * faceX / 100
      const top = (image.naturalHeight - size) * faceY / 100
      const canvas = document.createElement('canvas')
      canvas.width = 768
      canvas.height = 768
      canvas.getContext('2d')!.drawImage(image, left, top, size, size, 0, 0, 768, 768)
      setFaceReference(canvas.toDataURL('image/jpeg', 0.94))
    }).catch(() => { if (!cancelled) setError('Could not crop the face photo.') })
    return () => { cancelled = true }
  }, [faceSource, faceZoom, faceX, faceY])

  function resetFacePhoto() {
    setFaceSource('')
    setFaceReference('')
  }

  function restoreFrontPhoto() {
    setFaceSource('')
    setFaceReference(frames[0]?.dataUrl ?? '')
  }

  function adjustFaceCrop(update: () => void) {
    setFaceReference('')
    update()
  }

  function clearVideo() {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    if (originalVideoUrlRef.current) URL.revokeObjectURL(originalVideoUrlRef.current)
    videoUrlRef.current = ''
    originalVideoUrlRef.current = ''
    setVideoUrl('')
    setOriginalVideoUrl('')
    setInteractionId('')
  }

  function disconnect() {
    streamsRef.current.forEach(stopStream)
    streamsRef.current = emptyStreams()
    setStreams(streamsRef.current)
    setStatus('Cameras disconnected')
  }

  async function connect() {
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
      resetFacePhoto()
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
    if (streamsRef.current.some(Boolean)) disconnect()
    setAssignments((current) => current.map((value, position) => position === index ? deviceId : value))
    setFrames(emptyFrames())
    resetFacePhoto()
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
      setFaceSource('')
      setFaceReference(next[0]?.dataUrl ?? '')
      clearVideo()
      setCapturedTime(new Date(capturedAt).toLocaleTimeString())
      setStatus(`${liveCount} angles captured · review and generate`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Capture failed.')
    }
  }

  function captureFacePhoto() {
    setError('')
    const video = videoRefs.current[0]
    if (!streams[0] || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      setError('The Front camera is not ready for a face close-up.')
      return
    }
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1536 / video.videoWidth)
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
    setFaceZoom(2.5)
    setFaceX(50)
    setFaceY(30)
    setFaceReference('')
    setFaceSource(canvas.toDataURL('image/jpeg', 0.95))
    setStatus('Face close-up added as the primary identity reference')
  }

  async function loadFacePhoto(file: File | undefined) {
    if (!file) return
    setError('')
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10_000_000) {
      setError('Choose a JPEG, PNG, or WebP face photo under 10 MB.')
      return
    }
    setFacePhotoLoading(true)
    const objectUrl = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = objectUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, 1536 / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.round(image.naturalWidth * scale)
      canvas.height = Math.round(image.naturalHeight * scale)
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
      setFaceZoom(1)
      setFaceX(50)
      setFaceY(30)
      setFaceReference('')
      setFaceSource(canvas.toDataURL('image/jpeg', 0.95))
      setStatus('Face close-up added as the primary identity reference')
    } catch {
      setError('Could not read that face photo. Try a JPEG or PNG image.')
    } finally {
      URL.revokeObjectURL(objectUrl)
      setFacePhotoLoading(false)
    }
  }

  async function generate() {
    if (!captured || (outputMode === 'guided' && capturedCount < 4) || (outputMode !== 'exact' && (!apiKey || !model.trim()))) return
    setGenerating(true)
    setError('')
    clearVideo()
    setStatus('Preparing your video…')
    try {
      const selectedFrames = frames.filter((frame): frame is CapturedFrame => frame !== null)
      const aiResult = outputMode === 'ai'
        ? await generateOrbitVideo(selectedFrames, model.trim(), apiKey, setStatus, faceReference || undefined)
        : null
      const result: PhotoOrbitResult = aiResult
        ? { blob: aiResult.blob, extension: 'mp4' }
        : outputMode === 'guided'
          ? await generateGuidedOrbit(selectedFrames, model.trim(), apiKey, setStatus)
          : await makePhotoOrbit(selectedFrames)
      const { blob, extension } = result
      const url = URL.createObjectURL(blob)
      videoUrlRef.current = url
      setVideoUrl(url)
      setVideoExtension(extension)
      setInteractionId(aiResult?.interactionId ?? '')
      setStatus(outputMode === 'exact' ? 'Your original-photo video is ready' : 'Your orbit video is ready')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Video generation failed.')
      setStatus('Generation stopped')
    } finally {
      setGenerating(false)
    }
  }

  async function editVideo(kind: 'face' | 'orbit') {
    if (!interactionId || !faceReference || !videoUrl || originalVideoUrl || !apiKey) return
    setGenerating(true)
    setError('')
    try {
      const refined = kind === 'face'
        ? await refineFaceVideo(interactionId, faceReference, model.trim(), apiKey, setStatus)
        : await correctOrbitVideo(interactionId, faceReference, model.trim(), apiKey, setStatus)
      const nextUrl = URL.createObjectURL(refined.blob)
      originalVideoUrlRef.current = videoUrl
      setOriginalVideoUrl(videoUrl)
      videoUrlRef.current = nextUrl
      setVideoUrl(nextUrl)
      setInteractionId(refined.interactionId)
      setStatus(`${kind === 'face' ? 'Face refinement' : 'Orbit correction'} is ready. Compare it with the original.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Video edit failed.')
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
            <p>Connect three or four cameras, capture a person from different sides, and turn the views into a 360° orbit video.</p>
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
          <div className="section-heading"><div><div className="section-kicker">01 / THE SETUP</div><h2>Camera grid</h2><p>Assign three or four cameras, then click Connect cameras. The fourth angle is optional.</p></div><div className={`live-badge ${connected ? 'is-live' : ''}`}><span />{connected ? `${liveCount} CAMERAS LIVE` : 'CAMERAS OFFLINE'}</div></div>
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
          <div className="camera-actions"><div className="helper" aria-live="polite"><CircleHelp size={16} /><span>{devices.length ? `${devices.length} camera${devices.length === 1 ? '' : 's'} detected. Connect at least three, with a different device for each angle.` : 'Connect cameras and allow browser access to detect your devices.'}</span></div><button className={`button button-outline ${connected ? 'disconnect-button' : ''}`} onClick={connected ? disconnect : connect} disabled={busy || generating}>{busy ? <LoaderCircle className="spin" size={17} /> : connected ? <Unplug size={17} /> : <Video size={17} />}{busy ? 'Connecting…' : connected ? 'Disconnect cameras' : 'Connect cameras'}</button></div>
        </section>

        <section className="workspace capture-workspace">
          <div className="section-heading"><div><div className="section-kicker">02 / THE MOMENT</div><h2>Capture your angles</h2><p>One click grabs the current frame from every live camera.</p></div><button className="button button-primary" onClick={capture} disabled={!connected || busy || generating}><Aperture size={18} />{captured ? `Retake ${capturedCount} photos` : `Capture ${liveCount || '3–4'} photos`}</button></div>
          <div className="capture-grid">{ANGLES.map((angle, index) => <div className={`capture-tile ${frames[index] ? 'has-frame' : ''}`} key={angle.name}>{frames[index] ? <img src={frames[index]!.dataUrl} alt={`${angle.name} angle captured`} /> : <div className="capture-placeholder"><span className="capture-crosshair">+</span><span>{connected && !streams[index] ? 'ANGLE NOT ASSIGNED' : 'AWAITING CAPTURE'}</span></div>}<div className="capture-bottom"><span>{angle.number} / {angle.name.toUpperCase()}</span>{frames[index] ? <Check size={16} /> : <span>—</span>}</div></div>)}</div>
          {captured && <div className="captured-note"><Check size={15} />Captured together at {capturedTime}. Review the images before generating.</div>}
          {captured && <div className="source-downloads"><span>Save the original views for comparison:</span>{frames.map((frame, index) => frame && <a key={ANGLES[index].name} href={frame.dataUrl} download={`orbit-${ANGLES[index].name.toLowerCase()}.${index === 0 ? 'png' : 'jpg'}`}>{ANGLES[index].name} {index === 0 ? 'PNG' : 'JPG'}</a>)}</div>}
        </section>

        <section className="generation-section">
          <div className="generation-header"><div><div className="section-kicker">03 / THE RESULT</div><h2>Make it move<span className="title-spark">✳</span></h2><p>Create a continuous AI orbit from the camera views. Gemini generates new frames and may change the face, pose, position, logos, or objects.</p></div><div className="generation-symbol"><Clapperboard size={30} strokeWidth={1.4} /></div></div>
          <div className="mode-options" role="radiogroup" aria-label="Video method">
            <label className={`mode-option ${outputMode === 'guided' ? 'selected' : ''}`}><input type="radio" name="output-mode" checked={outputMode === 'guided'} onChange={() => { setOutputMode('guided'); clearVideo(); setError('') }} disabled={generating} /><strong>Guided full 360 orbit</strong><span>Uses all four views in order: Front, Right, Back, Left, Front. Four AI transitions are trimmed and blended into one continuous 10-second path; generated details can still change.</span></label>
            <label className={`mode-option ${outputMode === 'ai' ? 'selected' : ''}`}><input type="radio" name="output-mode" checked={outputMode === 'ai'} onChange={() => { setOutputMode('ai'); clearVideo(); setError('') }} disabled={generating} /><strong>Continuous 360° AI orbit</strong><span>Targets a smooth 10-second Front, Right, Back, Left, then Front orbit. AI may alter captured details.</span></label>
            <label className={`mode-option ${outputMode === 'exact' ? 'selected' : ''}`}><input type="radio" name="output-mode" checked={outputMode === 'exact'} onChange={() => { setOutputMode('exact'); clearVideo(); setError('') }} disabled={generating} /><strong>Original-photo sequence</strong><span>Ten-second video using the real camera photos. Face, pose, logos, and objects stay as captured; angle changes are cuts.</span></label>
          </div>
          {outputMode === 'ai' && captured && <div className="face-reference"><div><strong>Front face reference (automatic)</strong><p>The saved Front camera photo is selected automatically with your four-angle capture. Gemini receives that original photo unchanged. For more facial detail, you can optionally take a closer photo or upload one.</p><div className="face-reference-actions"><button type="button" className="button button-outline" onClick={captureFacePhoto} disabled={!streams[0] || generating || facePhotoLoading}>Take optional close-up</button><label className="face-upload" htmlFor="face-photo">Choose face photo</label><input id="face-photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { void loadFacePhoto(event.target.files?.[0]); event.target.value = '' }} disabled={generating || facePhotoLoading} />{faceSource && <button type="button" className="face-remove" onClick={restoreFrontPhoto} disabled={generating}>Use original Front photo</button>}</div>{faceSource && <div className="face-crop-controls"><label>Zoom <input type="range" min="1" max="6" step="0.1" value={faceZoom} onChange={(event) => adjustFaceCrop(() => setFaceZoom(Number(event.target.value)))} disabled={generating} /></label><label>Left / right <input type="range" min="0" max="100" value={faceX} onChange={(event) => adjustFaceCrop(() => setFaceX(Number(event.target.value)))} disabled={generating} /></label><label>Up / down <input type="range" min="0" max="100" value={faceY} onChange={(event) => adjustFaceCrop(() => setFaceY(Number(event.target.value)))} disabled={generating} /></label></div>}<small>{faceSource ? 'The cropped preview is what Gemini receives.' : 'The full original Front photo is what Gemini receives; no crop is applied.'}</small></div>{faceReference && <img className={faceSource ? '' : 'is-original'} src={faceReference} alt={faceSource ? 'Optional cropped face reference' : 'Original Front camera reference'} />}</div>}
          {outputMode !== 'exact' && <div className="generation-body"><div className="model-control"><label htmlFor="model"><Settings2 size={15} /> VIDEO MODEL</label><input id="model" value={model} onChange={(event) => setModel(event.target.value)} placeholder="gemini-omni-1.2-flash" spellCheck={false} disabled={generating} /><small>Enter the model ID you want to use. Default: Gemini Omni 1.2 Flash.</small></div><div className="key-status"><div className={`key-icon ${apiKey ? 'ready' : ''}`}>{apiKey ? <Check size={17} /> : <CircleAlert size={17} />}</div><div><strong>{apiKey ? 'API key present' : 'API key needed'}</strong><span>{apiKey ? 'Gemini checks this key when you generate' : 'Add VITE_GEMINI_API_KEY to your .env file'}</span></div></div></div>}
          <div className="generate-actions"><button className="button button-generate" onClick={generate} disabled={!captured || (outputMode === 'guided' && capturedCount < 4) || (outputMode !== 'exact' && (!apiKey || !model.trim())) || (outputMode === 'ai' && (facePhotoLoading || (faceSource && !faceReference))) || generating}>{generating ? <LoaderCircle className="spin" size={19} /> : outputMode !== 'exact' ? <Sparkles size={19} /> : <Film size={19} />}{generating ? 'Creating your video…' : outputMode === 'guided' ? 'Generate guided full orbit' : outputMode === 'ai' ? 'Generate single AI orbit' : 'Create original-photo video'}<span className="button-arrow">↗</span></button><span>{outputMode === 'guided' ? capturedCount < 4 ? 'Capture all four angles for guided orbit.' : 'Four Gemini requests; generation may take longer and cost more.' : outputMode === 'ai' ? 'AI generation may take a few minutes.' : 'Your original photos stay on this computer.'}</span></div>
          {videoUrl && <div className="result"><div className="result-title"><div><span className="result-dot" /> YOUR VIDEO IS READY</div><a className="download-link" href={videoUrl} download={`orbit-video.${videoExtension}`}><ArrowDownToLine size={16} /> Download {videoExtension.toUpperCase()}</a></div><div className="video-wrap"><video src={videoUrl} controls playsInline /><div className="video-side"><div className="video-side-icon"><Play size={20} fill="currentColor" /></div><h3>A moment<br />from every side.</h3><p>{outputMode === 'exact' ? 'Every view in this video comes from your real camera photos.' : outputMode === 'guided' ? 'Four camera transitions joined in captured angle order.' : 'Gemini generated one orbit from your camera references.'}</p><div className="video-side-footer"><Film size={15} /> {outputMode === 'exact' ? 'ORIGINAL CAMERA VIEWS' : 'AI ORBIT'} / {videoExtension.toUpperCase()}</div></div></div>{outputMode !== 'exact' && <div className="face-review"><img className={outputMode === 'guided' || !faceSource ? 'is-original' : ''} src={outputMode === 'guided' ? frames[0]?.dataUrl : faceReference || frames[0]?.dataUrl} alt="Original face for comparison" /><div><strong>Compare the face with your source photo</strong><p>Check the face and camera path: Front at 0s, Right at 2.5s, Back at 5s, Left at 7.5s, Front at 10s.</p>{interactionId && faceReference && !originalVideoUrl && <div className="result-edit-actions"><button type="button" className="button button-outline" onClick={() => editVideo('orbit')} disabled={generating}>Correct full 360 orbit</button><button type="button" className="button button-outline" onClick={() => editVideo('face')} disabled={generating}>Refine face</button></div>}{originalVideoUrl && <a className="download-link" href={originalVideoUrl} download="orbit-before-refinement.mp4">Download the first version</a>}<small>Each correction sends another video request to Gemini and may incur an additional charge.</small></div></div>}</div>}
        </section>

        {(status || error) && <div className={`status-toast ${error ? 'status-error' : ''}`} role={error ? 'alert' : 'status'}>{error ? <CircleAlert size={17} /> : generating || busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{error || status}</div>}
      </main>
      <footer><span><Aperture size={17} /> ORBIT STUDIO</span><span>MULTIPLE ANGLES. ONE SEAMLESS STORY.</span><span>MADE FOR THE MOMENT © 2026</span></footer>
    </div>
  )
}

export default App
