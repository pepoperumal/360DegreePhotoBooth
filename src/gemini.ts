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
  // Omni accepts no more than three reference images of one person. Prefer
  // angles that show facial features; the back view does not show the face.
  const originalFront = frames.find((frame) => frame.angle === 'Front')
  const faceFrame: CapturedFrame | undefined = faceReference
    ? { dataUrl: faceReference, capturedAt: originalFront?.capturedAt ?? Date.now(), angle: faceReference === originalFront?.dataUrl ? 'Front original photo' : 'Front face close-up' }
    : undefined
  const referenceFrames = [faceFrame, ...['Front', 'Right', 'Left'].map((angle) => frames.find((frame) => frame.angle === angle))]
    .filter((frame): frame is CapturedFrame => Boolean(frame))
  if (faceFrame) {
    const frontIndex = referenceFrames.findIndex((frame) => frame.angle === 'Front')
    if (frontIndex >= 0) referenceFrames.splice(frontIndex, 1)
  }
  for (const frame of frames) {
    if (referenceFrames.length >= 3) break
    if (!referenceFrames.includes(frame)) referenceFrames.push(frame)
  }
  referenceFrames.length = 3
  const input = referenceFrames.map((frame) => ({
    type: 'image',
    data: frame.dataUrl.split(',')[1],
    mime_type: frame.dataUrl.startsWith('data:image/png;') ? 'image/png' : 'image/jpeg',
  }))

  const angleOrder = referenceFrames.map((frame) => frame.angle.toLowerCase()).join(', ')
  // The images are passed in grid order; the text explains their roles.
  const prompt = [
    `These ${referenceFrames.length} photographs show the same consenting adult from these angles in order: ${angleOrder}. They are references for one person's identity, clothing, held items, and room. The first photograph is the authoritative face reference.`,
    'Make a 10-second, single-take 360-degree photobooth video. The PERSON stays in the same pose and position, facing one fixed direction. Only the CAMERA moves. Do not turn, spin, walk, or re-pose the person or move any held object.',
    'Match the camera path of a complete clockwise orbit at constant speed and constant radius: at 0 seconds show the Front view; at 2.5 seconds show the Right view; at 5 seconds show the Back view; at 7.5 seconds show the Left view; at 10 seconds return to the same Front view. Travel continuously through every intermediate angle. Complete exactly one full revolution, with no reversal, pause, jump, cut, or repeated segment.',
    'Keep the camera at roughly the subject\'s eye height and keep the subject centered and similarly sized throughout. Use close, medium framing like a 360 photobooth: head and upper body prominent, with any held object fully visible. Keep the same lens feel, horizon, lighting, and room as the captured views. The background must change with physical parallax as the camera travels around the stationary person.',
    'Preserve the facial structure, eyes, nose, mouth, skin tone, hairline, age, and distinctive features at every angle. Do not beautify, stylize, replace, or reinterpret the face. Preserve clothing, body proportions, every visible logo, brand mark, word, symbol, printed design, prop, furniture item, decoration, and background object from the supplied photographs. Keep their shapes, colors, positions, and counts consistent. Infer unseen angles conservatively. Do not add, remove, cover, rewrite, or redesign any existing logo, text, or object; do not invent new ones. Photorealistic, one continuous unbroken shot, no duplicate people.',
  ].join(' ')
  const requestInput = [
    ...input,
    {
      type: 'text',
      text: prompt,
    },
  ]

  onStatus(`Sending ${referenceFrames.length} angles to Gemini…`)
  const response = await checkedResponse(await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      input: requestInput,
      response_format: { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '10s' },
      generation_config: { video_config: { task: 'reference_to_video' } },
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

export async function generateOrbitSegment(
  start: CapturedFrame,
  end: CapturedFrame,
  model: string,
  apiKey: string,
  onStatus: (message: string) => void,
): Promise<Blob> {
  const image = (frame: CapturedFrame) => ({
    type: 'image',
    data: frame.dataUrl.split(',')[1],
    mime_type: frame.dataUrl.startsWith('data:image/png;') ? 'image/png' : 'image/jpeg',
  })
  const response = await checkedResponse(await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      input: [
        image(start),
        image(end),
        { type: 'text', text: `The first photo is the ${start.angle} camera view and the second photo is the ${end.angle} camera view of the same stationary person. Make a single continuous 3-second clockwise camera move of exactly 90 degrees from the first view to the second. Begin in the first view and end in the second view. The camera moves around the person at constant height and distance; the person does not turn, move, or change pose. Keep the face, hairstyle, clothing, held items, logos, lettering, and room consistent with both photos. No reverse, pause, cut, jump, zoom, new object, or changed pose.` },
      ],
      response_format: { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '3s' },
      background: false,
      stream: false,
      store: true,
    }),
  }))
  const interaction = await response.json()
  if (interaction.status === 'failed') throw new Error(interaction.error?.message ?? `${start.angle} to ${end.angle} transition failed.`)
  return downloadVideo(interaction, apiKey, onStatus)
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
        { type: 'text', text: 'Make the visible face match the person in this reference image more closely throughout the video. Keep the existing 10-second single-take camera path: Front at 0 seconds, Right at 2.5, Back at 5, Left at 7.5, and Front again at 10. The person stays stationary. Preserve the pose, clothing, room, lighting, logos, lettering, and all visible objects. Do not add, remove, redesign, or move any logo or object. Keep everything else the same.' },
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
        { type: 'text', text: 'Correct only the camera motion. Make this one continuous 10-second clockwise orbit around the stationary person at constant camera height, radius, and speed. At 0 seconds show Front, at 2.5 seconds Right, at 5 seconds Back, at 7.5 seconds Left, and at 10 seconds Front again. Complete one entire 360-degree revolution without a pause, reverse, cut, or jump. Keep the same face as the reference image. Keep the pose, held objects, clothing, logos, lettering, room, lighting, and all other details the same.' },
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
