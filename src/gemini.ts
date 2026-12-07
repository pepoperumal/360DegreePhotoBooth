export type CapturedFrame = { dataUrl: string; capturedAt: number; angle: string }
export type RecordedAction = { blob: Blob; url: string; mimeType: string; recordedAt: number }

const API = 'https://generativelanguage.googleapis.com/v1beta'

export type GeneratedVideo = { blob: Blob; interactionId: string; smoothingWarning?: string }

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

export async function generateActionOrbitVideo(
  recording: RecordedAction,
  frames: CapturedFrame[],
  model: string,
  apiKey: string,
  onStatus: (message: string) => void,
): Promise<GeneratedVideo> {
  onStatus('Uploading the 10-second action recording...')
  const upload = await fetch('/api/gemini-source', {
    method: 'POST',
    headers: { 'Content-Type': recording.mimeType },
    body: recording.blob,
  })
  const source = await upload.json().catch(() => {
    throw new Error('Could not read the source-video upload response. Restart the booth server.')
  })
  if (!upload.ok || typeof source.uri !== 'string') {
    throw new Error(source.error || 'Could not upload the source video to Gemini.')
  }

  const ordered = ['Front', 'Right', 'Back', 'Left']
    .map((angle) => frames.find((frame) => frame.angle === angle))
    .filter((frame): frame is CapturedFrame => Boolean(frame))
  const references = ordered.map((frame) => ({
    type: 'image',
    data: frame.dataUrl.split(',')[1],
    mime_type: frame.dataUrl.startsWith('data:image/png;') ? 'image/png' : 'image/jpeg',
  }))
  const prompt = `Generate one continuous 10-second video using the four attached photos of the same person and room. The photos are ordered FRONT, RIGHT, BACK, LEFT. Use them as visual references for the person and room. Generate every frame of the video, including the opening and closing frames.

CAMERA ORBIT
Complete exactly one smooth 360° orbit in this order:
0.00 s — FRONT
1.25 s — FRONT-RIGHT
2.50 s — RIGHT
3.75 s — BACK-RIGHT
5.00 s — BACK
6.25 s — BACK-LEFT
7.50 s — LEFT
8.75 s — FRONT-LEFT
Final frame — FRONT

Move the camera continuously in one direction at a constant speed, distance, height, and focal length. At 5.00 s, show the person directly from behind. From 7.50 s onward, visibly travel through LEFT and FRONT-LEFT before returning to FRONT. Reach FRONT on the final frame. No cuts, jumps, pauses, reversals, or zooms.

CENTER THE PERSON IN EVERY FRAME
Keep the midpoint of the person’s torso on the vertical centerline of the frame throughout the entire orbit. Keep the person at a consistent size and vertical position, with consistent headroom and enough space for their gestures. Compose the opening shot with the person centered even if the FRONT reference photo places them off-center. Keep the camera aimed at their torso as it moves.

KEEP THE PERSON’S POSE, GESTURE, AND FACING DIRECTION
Use the FRONT photo as the reference for the person’s pose and gesture throughout the shot. Match their stance, weight distribution, head angle, gaze direction, facial expression, shoulder position, elbow bend, wrist angle, hand position, and visible finger placement. Preserve which hand is doing what. If the person is holding an object, keep it in the same hand, with the same grip and position relative to their body.

Use the RIGHT, BACK, and LEFT photos to match the person’s appearance from those angles. If those photos show a different gesture or pose, carry the FRONT photo’s pose into those views. As the camera passes each side, the same pose should appear from a new viewpoint. A hand or object can naturally pass behind the body and reappear as the camera moves. Keep it in the same physical position while it is out of view.

The person stays planted in the same spot and faces the same fixed direction in the room from start to finish. Allow subtle breathing while holding the referenced pose. Keep the feet, hips, shoulders, and head from pivoting to follow the camera, including during the final quarter. Their face comes back into view solely because the camera moves around to the front.

GENERATE THE ENDING AS PART OF THE SAME SHOT
Render the final front-facing frame as the next generated frame of the continuous orbit. Carry the same pose, expression, hand placement, and object grip forward from the preceding frame. Match the centered opening camera position and framing while preserving the continuous motion, lighting, and room perspective. Never insert, replay, freeze, or crossfade to the original FRONT photo or any raw capture. End as the camera completes the circle, with no static hold.

Preserve the person’s face, hair, clothing, logos, and held objects. Keep the room and its objects fixed so the background perspective changes naturally as the camera moves. Show one full-frame view throughout, with no split screen, grids, duplicate people, text, or overlays.`
  onStatus('Generating a 360° orbit of the recorded action...')
  const response = await checkedResponse(await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      input: [...references, { type: 'video', uri: source.uri }, { type: 'text', text: prompt }],
      response_format: { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '10s' },
      background: false,
      stream: false,
      store: true,
    }),
  }))
  const interaction = await response.json()
  if (interaction.status === 'failed') {
    throw new Error(interaction.error?.message ?? 'Action orbit generation failed.')
  }
  const original = await downloadVideo(interaction, apiKey, onStatus)
  onStatus('Smoothing the camera orbit and loop...')
  try {
    const smoothed = await fetch('/api/smooth-orbit', {
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4' },
      body: original,
    })
    if (!smoothed.ok) {
      const result = await smoothed.json().catch(() => ({}))
      throw new Error(result.error || `Smoothing failed (HTTP ${smoothed.status}).`)
    }
    return { blob: await smoothed.blob(), interactionId: interaction.id }
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'Unknown processing error.'
    return { blob: original, interactionId: interaction.id, smoothingWarning: `The original generated video is available, but motion smoothing failed: ${detail}` }
  }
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
