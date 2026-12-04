# Orbit Studio

A React video booth that captures one frame from each of three or four browser-visible cameras and sends the photos to a Gemini video model to request a 360° orbit video.

## Run locally

1. Run `npm install`.
2. Copy `.env.example` to `.env` and set `VITE_GEMINI_API_KEY`. You can also set `VITE_VIDEO_MODEL` or change the model in the app. The default is `gemini-omni-1.2-flash`.
3. Run `npm run dev` and open the localhost URL shown by Vite.
4. Connect at least three cameras, assign them to Front / Right / Back / Left, click **Connect cameras**, and capture. One angle may remain unassigned with three cameras.
5. Click **Generate continuous 360 orbit** after capturing the angles. The app makes one Gemini video request.

If Gemini returns `API_KEY_INVALID`, create a new Gemini API key at [Google AI Studio](https://aistudio.google.com/api-keys), replace `VITE_GEMINI_API_KEY` in `.env`, and restart the app. Vite embeds `VITE_` values at build time, so when using `npm run preview`, rebuild before refreshing the page.

Camera access requires localhost or HTTPS. Selecting a camera only assigns it to an angle; click **Connect cameras** to start the feeds. Browser capture reads the current frames in one click handler; separate USB cameras are not hardware synchronized, so their exact exposure times may differ.

The `VITE_` prefix makes the Gemini key available in browser code. Use this setup for a private local booth. For a public deployment, move Gemini requests to a server and keep the key there.


**Continuous 360 AI orbit** asks Gemini Omni 1.2 to synthesize a smooth 10-second loop. Its documentation specifies up to three images per character, so the app prioritizes Front, Right, and Left when four angles are captured. The Front photo is used automatically as the face reference. You may replace it with an optional sharp close-up. Back is still captured and available for review. The prompt requests one complete camera revolution, a stationary person, and unchanged logos and objects. Gemini can still change generated frames; a 95% face match or exact preservation cannot be guaranteed. Generation requires paid model access and may incur charges.

API reference: [Gemini Omni video generation](https://ai.google.dev/gemini-api/docs/omni).
