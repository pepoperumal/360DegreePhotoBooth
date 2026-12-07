import { createServer } from 'node:http'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setDefaultResultOrder } from 'node:dns'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import ffmpegPath from 'ffmpeg-static'
import { createClient } from '@supabase/supabase-js'

setDefaultResultOrder('ipv4first')

try { process.loadEnvFile('.env') } catch (error) {
  if (error?.code !== 'ENOENT') throw error
}

const root = resolve('dist')
const port = Number(process.env.PORT || 4173)
const maxVideoBytes = 50 * 1024 * 1024
const actionDurationSeconds = 10
const actionFrameRate = 24
const actionFrameCount = actionDurationSeconds * actionFrameRate
const smoothFrameRate = actionFrameRate * 2
const smoothFrameCount = actionDurationSeconds * smoothFrameRate
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

function guestFromHeaders(headers) {
  let name, email, phone
  try {
    name = decodeURIComponent(headers['x-guest-name'] ?? '').trim()
    email = decodeURIComponent(headers['x-guest-email'] ?? '').trim()
    phone = decodeURIComponent(headers['x-guest-phone'] ?? '').trim()
  } catch {
    throw new Error('Enter valid guest details before sharing.')
  }
  const phoneDigits = phone.replace(/\D/g, '')
  if (!name || name.length > 100 || !email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[+0-9 ()-]{7,32}$/.test(phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
    throw new Error('Enter a name, valid email, and phone number before sharing.')
  }
  return { name, email, phone }
}

async function uploadVideo(request, response) {
  if (!request.headers['content-type']?.startsWith('video/mp4')) {
    return json(response, 415, { error: 'Only MP4 videos can be shared.' })
  }
  let guest
  try { guest = guestFromHeaders(request.headers) } catch (error) {
    return json(response, 400, { error: error.message })
  }
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_BUCKET, PUBLIC_SHARE_URL } = process.env
  const missing = Object.entries({ SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_BUCKET })
    .filter(([, value]) => !value).map(([name]) => name)
  if (missing.length) {
    return json(response, 503, { error: `Sharing needs ${missing.join(' and ')} in .env. Restart the booth server after adding them.` })
  }
  let sharePage = null
  try {
    if (PUBLIC_SHARE_URL) {
      sharePage = new URL(PUBLIC_SHARE_URL)
      if (sharePage.protocol !== 'https:') throw new Error('Public share page must use HTTPS.')
      if (sharePage.hostname.endsWith('.example') || sharePage.hostname === 'localhost') throw new Error('Set PUBLIC_SHARE_URL to your real public share page.')
    }
    if (new URL(SUPABASE_URL).protocol !== 'https:') throw new Error('Supabase URL must use HTTPS.')
    if (!/^[a-zA-Z0-9_-]+$/.test(SUPABASE_BUCKET)) throw new Error('Invalid Supabase bucket name.')
  } catch (error) {
    return json(response, 503, { error: error instanceof Error ? error.message : 'Invalid sharing configuration.' })
  }
  try {
    const chunks = []
    let length = 0
    for await (const chunk of request) {
      length += chunk.length
      if (length > maxVideoBytes) throw new Error('Video exceeds the 50 MB sharing limit.')
      chunks.push(chunk)
    }
    if (length === 0) return json(response, 400, { error: 'The video is empty.' })
    const path = `${randomUUID()}.mp4`
    const supabase = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const { data: bucketInfo, error: bucketError } = await supabase.storage.getBucket(SUPABASE_BUCKET)
    if (bucketError) throw new Error(`Could not access Supabase bucket: ${bucketError.message}`)
    if (!bucketInfo.public) throw new Error('The Supabase bucket must be public for permanent QR links.')
    const { error: tableError } = await supabase.from('video_submissions').select('id').limit(0)
    const guestTableMissing = tableError?.code === 'PGRST205'
    if (tableError && !guestTableMissing) throw new Error(`Could not access guest records: ${tableError.message}`)
    const bucket = supabase.storage.from(SUPABASE_BUCKET)
    const { error } = await bucket.upload(path, Buffer.concat(chunks), {
      contentType: 'video/mp4', cacheControl: '3600', upsert: false,
    })
    if (error) throw new Error(`Supabase upload failed: ${error.message}`)
    const { data } = bucket.getPublicUrl(path)
    if (!guestTableMissing) {
      try {
        const { error: recordError } = await supabase.from('video_submissions').insert({
          ...guest,
          video_path: path,
          video_url: data.publicUrl,
        })
        if (recordError) throw recordError
      } catch (recordError) {
        const { error: cleanupError } = await bucket.remove([path])
        const cleanupNote = cleanupError ? ` Uploaded file cleanup also failed: ${cleanupError.message}` : ''
        const detail = typeof recordError?.message === 'string' ? recordError.message : String(recordError)
        throw new Error(`Could not save guest details: ${detail}.${cleanupNote}`)
      }
    }
    const downloadUrl = new URL(data.publicUrl)
    downloadUrl.searchParams.set('download', 'orbit-video.mp4')
    if (sharePage) sharePage.searchParams.set('video', data.publicUrl)
    json(response, 201, {
      shareUrl: sharePage?.toString() ?? downloadUrl.toString(),
      videoUrl: data.publicUrl,
      downloadUrl: downloadUrl.toString(),
      directDownload: !sharePage,
      warning: guestTableMissing
        ? 'Your video and QR link are ready, but your contact details were not saved. Ask the booth operator to finish sharing setup.'
        : null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not share this video.'
    json(response, message.includes('50 MB') ? 413 : 502, { error: message })
  }
}

async function normalizeActionVideo(source) {
  const directory = await mkdtemp(join(tmpdir(), 'orbit-action-'))
  const input = join(directory, 'source.webm')
  const output = join(directory, 'normalized.mp4')
  try {
    await writeFile(input, source)
    await new Promise((resolveRun, rejectRun) => {
      const ffmpeg = spawn(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y', '-i', input,
        '-vf', `fps=${actionFrameRate},setpts=N/(${actionFrameRate}*TB)`,
        '-frames:v', String(actionFrameCount), '-an', '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '23', '-pix_fmt', 'yuv420p', '-r', String(actionFrameRate), '-movflags', '+faststart', output,
      ], { windowsHide: true })
      let errors = ''
      let progress = ''
      ffmpeg.stdout.on('data', (chunk) => { progress += chunk.toString() })
      ffmpeg.stderr.on('data', (chunk) => { errors = (errors + chunk.toString()).slice(-1500) })
      ffmpeg.on('error', rejectRun)
      ffmpeg.on('close', (code) => {
        if (code !== 0) return rejectRun(new Error(`Could not normalize the recording: ${errors || `ffmpeg exited ${code}`}`))
        const frames = [...progress.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]
        if (frames !== String(actionFrameCount)) return rejectRun(new Error(`The recording ended before ${actionDurationSeconds} seconds. Record again to preserve continuous action.`))
        resolveRun()
      })
    })
    return await readFile(output)
  } finally {
    await Promise.allSettled([unlink(input), unlink(output)])
    await rmdir(directory)
  }
}

async function uploadGeminiSource(request, response) {
  const sourceMimeType = request.headers['content-type']?.split(';')[0]
  if (sourceMimeType !== 'video/webm' && sourceMimeType !== 'video/mp4') {
    return json(response, 415, { error: 'The recording must be WebM or MP4.' })
  }
  const apiKey = process.env.VITE_GEMINI_API_KEY?.trim()
  if (!apiKey) return json(response, 503, { error: 'Set VITE_GEMINI_API_KEY in .env and restart the booth server.' })
  try {
    const chunks = []
    let length = 0
    for await (const chunk of request) {
      length += chunk.length
      if (length > maxVideoBytes) throw new Error('The source recording exceeds the 50 MB upload limit.')
      chunks.push(chunk)
    }
    if (!length) return json(response, 400, { error: 'The source recording is empty.' })
    const normalized = await normalizeActionVideo(Buffer.concat(chunks))
    if (normalized.length > maxVideoBytes) throw new Error('The normalized recording exceeds the 50 MB upload limit.')
    const mimeType = 'video/mp4'
    const start = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(normalized.length),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: 'orbit-front-camera-action' } }),
    })
    if (!start.ok) throw new Error(`Gemini file upload could not start (HTTP ${start.status}).`)
    const uploadUrl = start.headers.get('x-goog-upload-url')
    if (!uploadUrl) throw new Error('Gemini did not return a file upload URL.')
    const location = new URL(uploadUrl)
    if (location.protocol !== 'https:' || !location.hostname.endsWith('.googleapis.com')) {
      throw new Error('Gemini returned an unexpected file upload URL.')
    }
    const upload = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Offset': '0',
        'X-Goog-Upload-Command': 'upload, finalize',
        'Content-Type': mimeType,
      },
      body: normalized,
    })
    if (!upload.ok) throw new Error(`Gemini rejected the source recording (HTTP ${upload.status}).`)
    let file = (await upload.json()).file
    if (!file?.name) throw new Error('Gemini did not return the uploaded file.')
    for (let attempt = 0; file.state === 'PROCESSING' && attempt < 120; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      const status = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, {
        headers: { 'x-goog-api-key': apiKey },
      })
      if (!status.ok) throw new Error(`Gemini could not process the source recording (HTTP ${status.status}).`)
      file = await status.json()
    }
    if (file.state !== 'ACTIVE' || !file.uri) throw new Error('Gemini could not finish processing the source recording.')
    json(response, 201, { uri: file.uri })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not upload the source recording.'
    json(response, message.includes('50 MB') ? 413 : 502, { error: message })
  }
}

async function smoothOrbitVideo(request, response) {
  if (request.headers['content-type']?.split(';')[0] !== 'video/mp4') {
    return json(response, 415, { error: 'The generated video must be MP4.' })
  }
  const directory = await mkdtemp(join(tmpdir(), 'orbit-smooth-'))
  const input = join(directory, 'generated.mp4')
  const output = join(directory, 'smooth.mp4')
  try {
    const chunks = []
    let length = 0
    for await (const chunk of request) {
      length += chunk.length
      if (length > maxVideoBytes) throw new Error('The generated video exceeds the 50 MB processing limit.')
      chunks.push(chunk)
    }
    if (!length) return json(response, 400, { error: 'The generated video is empty.' })
    await writeFile(input, Buffer.concat(chunks))
    const filter = `[0:v]trim=start_frame=0:end_frame=${actionFrameCount},setpts=PTS-STARTPTS[main];[0:v]trim=start_frame=0:end_frame=5,setpts=PTS-STARTPTS[wrap];[main][wrap]concat=n=2:v=1:a=0,minterpolate=fps=${smoothFrameRate}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,trim=end_frame=${smoothFrameCount},setpts=PTS-STARTPTS[v]`
    await new Promise((resolveRun, rejectRun) => {
      const ffmpeg = spawn(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y', '-i', input,
        '-filter_complex', filter, '-map', '[v]', '-frames:v', String(smoothFrameCount),
        '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-r', String(smoothFrameRate), '-movflags', '+faststart', output,
      ], { windowsHide: true })
      let errors = ''
      let progress = ''
      ffmpeg.stdout.on('data', (chunk) => { progress += chunk.toString() })
      ffmpeg.stderr.on('data', (chunk) => { errors = (errors + chunk.toString()).slice(-1500) })
      ffmpeg.on('error', rejectRun)
      ffmpeg.on('close', (code) => {
        if (code !== 0) return rejectRun(new Error(`Could not smooth the orbit: ${errors || `ffmpeg exited ${code}`}`))
        const frames = [...progress.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]
        if (frames !== String(smoothFrameCount)) return rejectRun(new Error('Gemini returned fewer than 10 seconds of video; the orbit could not be smoothed.'))
        resolveRun()
      })
    })
    const video = await readFile(output)
    response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': video.length, 'Cache-Control': 'no-store' })
    response.end(video)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not smooth the orbit.'
    json(response, message.includes('50 MB') ? 413 : 422, { error: message })
  } finally {
    await Promise.allSettled([unlink(input), unlink(output)])
    await rmdir(directory)
  }
}

async function serveFile(request, response) {
  let pathname
  try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname) } catch {
    return json(response, 400, { error: 'Invalid URL.' })
  }
  const file = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`)
  if (file !== root && !file.startsWith(root + sep)) return json(response, 403, { error: 'Forbidden.' })
  try {
    const contents = await readFile(file)
    const extension = file.slice(file.lastIndexOf('.'))
    response.writeHead(200, { 'Content-Type': contentTypes[extension] || 'application/octet-stream', 'Cache-Control': 'no-store' })
    response.end(contents)
  } catch {
    json(response, 404, { error: 'Page not found.' })
  }
}

createServer((request, response) => {
  if (request.method === 'POST' && request.url === '/api/share') {
    void uploadVideo(request, response)
  } else if (request.method === 'POST' && request.url === '/api/gemini-source') {
    void uploadGeminiSource(request, response)
  } else if (request.method === 'POST' && request.url === '/api/smooth-orbit') {
    void smoothOrbitVideo(request, response)
  } else if (request.method === 'GET' || request.method === 'HEAD') {
    void serveFile(request, response)
  } else {
    json(response, 405, { error: 'Method not allowed.' })
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Orbit Studio is running at http://127.0.0.1:${port}/`)
})
