# Orbit Studio

A React video booth that captures one frame from each of three or four browser-visible cameras and sends the photos to a Gemini video model to request a 360° orbit video.

## Run locally

1. Run `npm install`.
2. Copy `.env.example` to `.env` and set `VITE_GEMINI_API_KEY`. You can also set `VITE_VIDEO_MODEL` or change the model in the app. The default is `gemini-omni-1.2-flash`.
3. Run `npm run dev` and open the localhost URL shown by Vite.
4. Connect at least three cameras, assign them to Front / Right / Back / Left, click **Connect cameras**, and capture. One angle may remain unassigned with three cameras.
5. Choose **Guided full 360 orbit** to build four ordered camera transitions, **Continuous 360 AI orbit** for one faster generation, or **Original-photo sequence** for a video made only from the real photos.

If Gemini returns `API_KEY_INVALID`, create a new Gemini API key at [Google AI Studio](https://aistudio.google.com/api-keys), replace `VITE_GEMINI_API_KEY` in `.env`, and restart the app. Vite embeds `VITE_` values at build time, so when using `npm run preview`, rebuild before refreshing the page.

Camera access requires localhost or HTTPS. Selecting a camera only assigns it to an angle; click **Connect cameras** to start the feeds. Browser capture reads the current frames in one click handler; separate USB cameras are not hardware synchronized, so their exact exposure times may differ.

The `VITE_` prefix makes the Gemini key available in browser code. Use this setup for a private local booth. For a public deployment, move Gemini requests to a server and keep the key there.

**Original-photo sequence** records a 10-second video from the real camera photos in angle order, then returns to Front. It keeps the photographed face, pose, logos, and objects as captured, but the changes between angles are cuts rather than a continuous 3D rotation. The browser records this locally as MP4 when supported or WebM otherwise; no Gemini key is needed for this mode.

**Guided full 360 orbit** requires all four camera views. It creates four 3-second Gemini first/last-frame transitions (Front to Right, Right to Back, Back to Left, Left to Front), then trims their eased endpoints and blends the joins on one 10-second timeline. Keep the browser tab visible during the final join. This makes four paid Gemini requests and needs a browser that can record the joined video. The order of the four captured views is enforced, but Gemini can still change faces, poses, logos, or objects between them.
**Continuous 360° AI orbit** asks Gemini Omni 1.2 to synthesize new frames. Its documentation specifies up to **three images per character**, so the app prioritizes Front, Right, and Left as references when four angles are captured. For stronger facial detail, capture a close-up from the Front camera after the four-angle capture, or choose a sharp photo of the same person's face. The close-up replaces the wide Front view in the API request; Right and Left remain as profile references. Back is still captured and available for review. The AI model may alter the face or clothing, and a 95% identity match or exact orbit cannot be guaranteed. Generation requires paid model access and may incur charges.

API reference: [Gemini Omni video generation](https://ai.google.dev/gemini-api/docs/omni).
