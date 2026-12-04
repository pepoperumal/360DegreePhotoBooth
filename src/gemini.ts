export type CapturedFrame = { dataUrl: string; capturedAt: number; angle: string }

const API = 'https://generativelanguage.googleapis.com/v1beta'

export type GeneratedVideo = { blob: Blob; interactionId: string }

function outputVideo(interaction: any): { data?: string; uri?: string; mime_type?: string } | undefined {
  return interaction.steps?.flatMap((step: any) => step.content ?? [])
    .find((content: any) => content.type === 'video') ?? interaction.output_video
}

async function checkedResponse(response: Response) {
  if (response.ok) return response
  const raw = await response.text().catch(() => '')
  let body: any = null
  try { body = JSON.parse(raw) } catch { /* Some provider errors are plain text. */ }
  const error = Array.isArray(body) ? body[0]?.error : body?.error
  const providerMessage = [
    error?.message,
    typeof error === 'string' ? error : null,
    body?.message,
    body?.detail,
    body?.error_description,
  ].find((value) => typeof value === 'string' && value.trim())
  if (error?.details?.some((detail: any) => detail.reason === 'API_KEY_INVALID')) {
    throw new Error('Gemini rejected this API key. Create a new key in Google AI Studio, replace VITE_GEMINI_API_KEY in .env, then rebuild and refresh the app.')
  }
  const detail = providerMessage ?? raw.trim() ?? response.statusText ?? 'Request rejected'
  throw new Error(`Gemini HTTP ${response.status}: ${detail.slice(0, 800)}`)
}

export async function generateOrbitVideo(
  frames: CapturedFrame[],
  model: string,
  apiKey: string,
  onStatus: (message: string) => void,
  faceReference?: string,
): Promise<GeneratedVideo> {
  const originalFront = frames.find((frame) => frame.angle === 'Front')
  const cameraFrames = ['Front', 'Right', 'Back', 'Left']
    .map((angle) => frames.find((frame) => frame.angle === angle))
    .filter((frame): frame is CapturedFrame => Boolean(frame))
  const closeUp: CapturedFrame[] = faceReference && faceReference !== originalFront?.dataUrl
    ? [{ dataUrl: faceReference, capturedAt: originalFront?.capturedAt ?? Date.now(), angle: 'Face close-up' }]
    : []
  const referenceFrames = [...closeUp, ...cameraFrames]
  const input = referenceFrames.map((frame) => ({
    type: 'image',
    data: frame.dataUrl.split(',')[1],
    mime_type: frame.dataUrl.startsWith('data:image/png;') ? 'image/png' : 'image/jpeg',
  }))

  const prompt = [
    closeUp.length ? 'The first image is an optional face close-up for identity only. The following images show the same frozen scene from fixed cameras.' : '',
    `These ${cameraFrames.length} camera photographs show one real person and one real room at the same frozen instant.`,
    'Make a 10-second photorealistic bullet-time shot: time is completely stopped for the person and everything the person holds, while only the physical camera travels smoothly around the person in one complete 360-degree circle at a constant radius, height, and speed. Keep the person planted at the same point and facing the same fixed direction in the room for the entire video. The face, expression, hair, torso, shoulders, elbows, wrists, fingers, legs, feet, clothing, held objects, their tilt, logos, cables, and every other object are totally motionless relative to the room. Do not animate the person, shift the pose, rotate the body, turn the head, move a held object, or change its position. Only the changing viewpoint and background parallax show motion. One continuous camera take with no cuts, jumps, dissolves, ghost images, reversals, pauses, or moving objects. Preserve the photographic face and all original details.',
  ].join(' ')
  const requestInput = [
    ...input,
    {
      type: 'text',
      text: prompt,
    },
  ]

  onStatus(`Sending ${cameraFrames.length} frozen-scene references to Gemini…`)
  const response = await checkedResponse(await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      input: requestInput,
      response_format: { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '10s' },
      background: false,
      stream: false,
      store: true,
    }),
  }))
  const interaction = await response.json()
  if (interaction.status === 'failed') {
    throw new Error(interaction.error?.message ?? 'Video generation failed.')
  }
  return { blob: await downloadVideo(interaction, apiKey, onStatus), interactionId: interaction.id }
}

export async function refineFaceVideo(
  interactionId: string,
  faceReference: string,
  model: string,
  apiKey: string,
  onStatus: (message: string) => void,
): Promise<GeneratedVideo> {
  onStatus('Asking Gemini to refine facial likeness…')
  const response = await checkedResponse(await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      previous_interaction_id: interactionId,
      input: [
        { type: 'image', data: faceReference.split(',')[1], mime_type: faceReference.startsWith('data:image/png;') ? 'image/png' : 'image/jpeg' },
        { type: 'text', text: 'Make the visible face match the person in this reference image more closely throughout the video. Keep the existing single continuous camera circle. Freeze the person, pose, held objects, clothing, room, lighting, logos, lettering, and all visible objects in place. Only the camera moves. Keep everything else the same.' },
      ],
      response_format: { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '10s' },
      background: false,
      stream: false,
      store: true,
    }),
  }))
  const interaction = await response.json()
  if (interaction.status === 'failed') throw new Error(interaction.error?.message ?? 'Face refinement failed.')
  return { blob: await downloadVideo(interaction, apiKey, onStatus), interactionId: interaction.id }
}

export async function correctOrbitVideo(
  interactionId: string,
  faceReference: string,
  model: string,
  apiKey: string,
  onStatus: (message: string) => void,
): Promise<GeneratedVideo> {
  onStatus('Asking Gemini to complete the camera orbit…')
  const response = await checkedResponse(await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      previous_interaction_id: interactionId,
      input: [
        { type: 'image', data: faceReference.split(',')[1], mime_type: faceReference.startsWith('data:image/png;') ? 'image/png' : 'image/jpeg' },
        { type: 'text', text: 'Correct only the camera motion. Make one continuous 10-second clockwise circle around the person at constant camera height, radius, and speed. The camera alone moves through one full 360-degree revolution without a pause, reverse, cut, or jump. Freeze the person in the same position and pose, with the same face as the reference image. Keep held objects, clothing, logos, lettering, room, lighting, and all other details the same.' },
      ],
      response_format: { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '10s' },
      background: false,
      stream: false,
      store: true,
    }),
  }))
  const interaction = await response.json()
  if (interaction.status === 'failed') throw new Error(interaction.error?.message ?? 'Orbit correction failed.')
  return { blob: await downloadVideo(interaction, apiKey, onStatus), interactionId: interaction.id }
}

async function downloadVideo(interaction: any, apiKey: string, onStatus: (message: string) => void): Promise<Blob> {
  const video = outputVideo(interaction)
  if (!video) throw new Error('Gemini did not return a video. Check the model and its video access.')
  if (video.data) {
    const bytes = Uint8Array.from(atob(video.data), (character) => character.charCodeAt(0))
    return new Blob([bytes], { type: video.mime_type ?? 'video/mp4' })
  }
  if (!video.uri) throw new Error('Gemini returned a video without downloadable data.')

  const match = video.uri.match(/\/files\/([^/:?]+)(?:\:download)?/)
  if (!match) throw new Error('Gemini returned an unrecognized video file URI.')
  const fileId = match[1]
  onStatus('Rendering video…')
  for (let attempt = 0; attempt < 120; attempt++) {
    const statusResponse = await checkedResponse(await fetch(`${API}/files/${fileId}`, {
      headers: { 'x-goog-api-key': apiKey },
    }))
    const file = await statusResponse.json()
    if (file.state === 'FAILED') throw new Error('Gemini could not finish processing the video.')
    if (file.state === 'ACTIVE') {
      onStatus('Downloading video…')
      const download = await checkedResponse(await fetch(`${API}/files/${fileId}:download?alt=media`, {
        headers: { 'x-goog-api-key': apiKey },
      }))
      return download.blob()
    }
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
  throw new Error('Video processing timed out. Please try again.')
}
