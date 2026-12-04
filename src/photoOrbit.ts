import type { CapturedFrame } from './gemini'

export type PhotoOrbitResult = { blob: Blob; extension: 'mp4' | 'webm' }

const DURATION_MS = 10_000
const FRONT_RETURN_MS = 500
const FRAME_RATE = 24

function supportedMimeType() {
  return [
    'video/mp4;codecs="avc1.42E01E"',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ].find((type) => MediaRecorder.isTypeSupported(type))
}

export async function makePhotoOrbit(frames: CapturedFrame[]): Promise<PhotoOrbitResult> {
  if (frames.length < 3) throw new Error('Capture at least three camera views first.')
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error('This browser cannot record the photo video. Try a recent Chrome or Edge browser.')
  }

  const ordered = ['Front', 'Right', 'Back', 'Left']
    .map((angle) => frames.find((frame) => frame.angle === angle))
    .filter((frame): frame is CapturedFrame => Boolean(frame))
  const images = await Promise.all(ordered.map(async (frame) => {
    const image = new Image()
    image.src = frame.dataUrl
    await image.decode()
    return image
  }))

  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare the photo video canvas.')

  const draw = (image: HTMLImageElement) => {
    context.fillStyle = '#000'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const scale = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight)
    const width = image.naturalWidth * scale
    const height = image.naturalHeight * scale
    context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
  }
  draw(images[0])

  const stream = canvas.captureStream(FRAME_RATE)
  const mimeType = supportedMimeType()
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : { videoBitsPerSecond: 8_000_000 })
  const extension = recorder.mimeType.includes('mp4') ? 'mp4' : 'webm'

  return new Promise<PhotoOrbitResult>((resolve, reject) => {
    const chunks: BlobPart[] = []
    let timer: number | undefined
    const cleanup = () => {
      if (timer !== undefined) window.clearInterval(timer)
      stream.getTracks().forEach((track) => track.stop())
    }
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
    recorder.onerror = () => {
      cleanup()
      reject(new Error('The browser could not record the photo video.'))
    }
    recorder.onstop = () => {
      cleanup()
      const blob = new Blob(chunks, { type: recorder.mimeType })
      if (blob.size) resolve({ blob, extension })
      else reject(new Error('The browser recorded an empty photo video.'))
    }

    recorder.start()
    const started = performance.now()
    const angleDuration = (DURATION_MS - FRONT_RETURN_MS) / images.length
    timer = window.setInterval(() => {
      const elapsed = performance.now() - started
      if (elapsed >= DURATION_MS) {
        recorder.stop()
        return
      }
      const index = elapsed >= DURATION_MS - FRONT_RETURN_MS
        ? 0
        : Math.min(images.length - 1, Math.floor(elapsed / angleDuration))
      draw(images[index])
    }, 1000 / FRAME_RATE)
  })
}
