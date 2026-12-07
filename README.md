# Orbit Studio

A React video booth that records a full-frame 10-second Front camera action clip and sends it to Gemini with still references from four angles to request a 360° orbit video.

## Run locally

1. Run `npm install`.
2. Copy `.env.example` to `.env` and set `VITE_GEMINI_API_KEY`. You can also set `VITE_VIDEO_MODEL` or change the model in the app. The default is `gemini-omni-1.2-flash`.
3. Run `npm run build`, then `npm run serve`, and open `http://127.0.0.1:4173/`.
4. Enter the guest's name, email, and phone number on the opening screen, or click **Continue as test guest** to use `Test Guest`, `test@example.com`, and `+1 202 555 0100` with one click. Test videos are saved in Supabase with those sample details. Then connect all four cameras, assign them to Front / Right / Back / Left, and click **Record 10 seconds** or set a start timer. The browser captures four still references, temporarily releases the cameras, then reopens Front alone and records its full-frame action as WebM or MP4. Start acting when the recording countdown appears. The other views return after recording.
5. Review the action recording, then click **Generate action 360 orbit**. The booth server normalizes the browser recording to 10.00 seconds at 24 fps and uploads it to Gemini Files API. If the camera drops frames, that can still appear as stutter in the source; recording with only Front active reduces the load but cannot fix USB or lighting problems. The app asks Gemini Omni to generate a moving-action orbit in the captured room. The output MP4 can be saved to Supabase and shared by QR code.

## QR video sharing with Supabase

1. Create a **public** Supabase Storage bucket named `360-video`. A public bucket lets a guest watch or download a video from its unique link. Keep uploads restricted; the booth server uses a secret key, so no anonymous upload policy is needed.
2. Run `supabase/migrations/20261205_create_video_submissions.sql` in the Supabase SQL Editor. This creates the private `video_submissions` table. Each completed video gets one record with `name`, `email`, `phone`, `video_path`, and `video_url`. Row level security is enabled, with no public read policy, so contact details are available to the server and in the Supabase dashboard rather than in the guest's QR link. If the table has not been created yet, video upload and QR sharing still work, but the app warns that guest details were not saved.
3. In `.env`, set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `SUPABASE_BUCKET`. Use a current Supabase secret key (or legacy service role key) only in this local server environment. Never use a `VITE_` prefix for it or commit it.
4. Run `npm run build`, then `npm run serve` on the photobooth computer. Open `http://127.0.0.1:4173/`. The local server uploads each completed MP4, inserts the matching guest record, and creates a QR code for direct download. A guest can scan it anywhere to download the video. The result page also offers **Watch video**, **Download video**, and **Save QR code** links. The QR link stays valid while the public video remains in the bucket.
5. To show a watch-and-download page after scanning instead of starting the download directly, deploy `public/share/index.html` as a public HTTPS page and set `PUBLIC_SHARE_URL` to its URL. This page contains no Gemini or Supabase secret.

If Supabase sharing or record insertion fails, the generated video remains available for local download and the app offers **Retry sharing**. If record insertion fails, the server removes the newly uploaded MP4. The local upload limit is 50 MB. `npm run dev` and `npm run preview` do not provide the upload endpoint; use `npm run serve` for QR sharing. Use **Start new guest** between sessions; it clears the prior guest's details and local video from the booth screen.

If Gemini returns `API_KEY_INVALID`, create a new Gemini API key at [Google AI Studio](https://aistudio.google.com/api-keys), replace `VITE_GEMINI_API_KEY` in `.env`, and restart the app. Vite embeds `VITE_` values at build time, so when using `npm run preview`, rebuild before refreshing the page.

Camera access requires localhost or HTTPS. Selecting a camera only assigns it to an angle; choosing a camera already assigned elsewhere swaps the two angle assignments. Click **Connect cameras** to start the feeds. The Front clip records directly from its camera stream without redrawing four feeds into a grid. The Front camera requests 640×480 at 30 fps, the three reference cameras request 640×360 at 15 fps while gathering stills, and the recorder uses 2.5 Mbps. During recording, only Front remains active to free camera and USB bandwidth. The app waits for Front to deliver frames and rejects a negotiated rate below 24 fps. A webcam can still drop frames despite reporting 30 fps; if the saved source clip stutters, check USB bandwidth, lighting, and camera frame-rate settings. Use `npm run serve` for source-video upload and QR sharing; `npm run dev` and `npm run preview` do not provide those endpoints.

The `VITE_` prefix makes the Gemini key available in browser code. Use this setup for a private local booth. For a public deployment, move Gemini requests to a server and keep the key there.


**Moving-action 360 AI orbit** sends one full-frame Front action video plus still references from Front, Right, Back, and Left to Gemini Omni 1.2. The prompt asks for one continuous orbit with no grid or panels and for the person and real room to remain consistent. The person keeps facing the original Front direction, so the Back view shows their back. After Gemini generates the clip, the local server uses motion interpolation between frames, including the last-to-first boundary, and exports a silent 10-second MP4 at 48 fps. If interpolation fails, the original Gemini video remains available with a warning. Gemini can still introduce motion artifacts or change generated details; an exact action, constant camera speed, background match, face match, or seamless action loop cannot be guaranteed. For a natural loop, the person should finish close to their starting pose. Generation requires paid model access and may incur charges.

API reference: [Gemini Omni video generation](https://ai.google.dev/gemini-api/docs/omni).
