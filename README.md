# Trinetra

Trinetra is a real-time media-forensics prototype for exploring suspicious content. It combines an Express API, a static frontend, transparent image heuristics, text/URL checks, and community reports. It is an educational triage tool, not a fact-checking authority or a forensic determination.

## Features

- Image upload with drag-and-drop preview, streamed analysis stages, risk score, and per-signal explanations.
- SHA-256 identification, EXIF/software/timestamp inspection, magic-byte checks, coarse file/dimension checks, JPEG recompression difference analysis, edge energy, RGB spread, and clipped-color measurements.
- Optional external image-model adapter, fused with local signals when configured.
- Existing text/URL heuristics, report intake, resources, and health endpoint.
- MIME allowlist and 10 MB upload limit; temporary uploads are removed after processing.

## Project Structure

```text
backend/             Express API and image-forensics service
frontend/            Static app served by Express or published to Pages
frontend/assets/     Frontend logos and images
tests/               Node built-in API and analyzer tests
uploads/             Temporary upload files, created automatically and gitignored
```

The legacy root `assets/` directory is retained for compatibility; the application uses `frontend/assets/`.

## Architecture

```text
Browser Frontend
      |
      v
Express API -----> Text / URL Heuristics
      |
      v
Image Forensic Pipeline
  +-- Metadata & Provenance (EXIF, software, timestamps)
  +-- File Integrity (MIME, magic bytes, SHA-256, dimensions)
  +-- ELA Proxy (in-memory JPEG recompression and patch differences)
  +-- Frequency & Color (edge energy, RGB spread, clipping)
  +-- Optional ML Adapter (VISION_API_URL + VISION_API_KEY)
      |
      v
Weighted Risk Engine -> JSON response / SSE progress -> In-memory hash index
```

`frontend/` is static and served by the backend in local development. It uses `window.__TRINETRA_API__` when configured, otherwise the current origin. The API allows `http://localhost:3000` and `https://supriya1306-ss.github.io`; set `FRONTEND_ORIGINS` to a comma-separated list for additional frontend origins.

## How Image Analysis Works

The synchronous media endpoint and its SSE counterpart run the same pipeline. Stage 1 checks the declared MIME type against the file signature. Stage 2 hashes the original bytes and examines available EXIF metadata. Stage 3 decodes a bounded 512-pixel sample to calculate recompression-difference, local edge, channel-spread, and clipping measurements. Stage 4 combines signed heuristic weights into a `riskScore` from 0 to 100 and indexes the result by hash in memory.

The response includes `verdict` (`likely_authentic`, `needs_review`, or `likely_manipulated_or_ai`), a heuristic `confidence` estimate, `mode`, SHA-256, dimensions, timings, and signals shaped as `{ name, status, weight, detail, value }`. These are deterministic engineering heuristics, not calibrated probabilities. Missing metadata is common in social-media exports; ELA, smoothness, color, size, and aspect-ratio indicators can all flag genuine images or miss manipulated ones. They must not be interpreted as proof.

If both `VISION_API_URL` and `VISION_API_KEY` are set, the adapter sends JSON `{ "imageBase64": "..." }` and expects `{ "manipulationScore": 0..1, "confidence": 0..1, "model": "name" }`. The score is fused equally with the local score; provider confidence is informational and not independently calibrated. Requests time out after eight seconds. Without credentials, analysis runs locally with `mode: "local_forensics"`. MP4 files pass MIME/container validation but receive a `needs_review` result because frame-level video analysis is not implemented.

## Quick Start

Requires Node.js 22 LTS (or a compatible current release) with built-in `node:test` support. From PowerShell or a terminal:

```bash
git clone https://github.com/supriya1306-ss/trinetra.git && cd trinetra
npm install
npm test
npm run dev
```

Open `http://localhost:3000` to use the app. Use `npm run dev` for the integrated experience; do not open `index.html` directly as a `file://` URL. In another terminal, confirm the API is live:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

The response includes `status: ok`, uptime, and a timestamp. Try text analysis or drop a JPEG, PNG, or WebP image into the image-forensics area. `npm test` uses a generated PNG, so no sample upload is required.

If you prefer VS Code's **Go Live** extension, keep `npm run dev` running in a separate terminal as the API. Open the Go Live URL (usually `http://127.0.0.1:5500`); the page automatically targets the API on port `3000`. The Express server allows local development origins for this setup.

To configure an external provider locally, copy `.env.example` to `.env` and export its values in your shell or use your deployment platform's environment settings. The project does not load `.env` automatically.

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/health` | Service status, uptime, and timestamp. |
| POST | `/api/detect` | Analyze JSON `text` and/or `url`; at least one is required. |
| POST | `/api/detect/media` | Multipart field `file`; returns a structured JSON analysis. |
| POST | `/api/detect/media/stream` | Same upload and result, with progress and completion SSE events. |
| POST | `/api/report` | Submit a report; requires `text` or `url`. |
| GET | `/api/report` | List reports held in memory. |
| GET | `/api/resources` | Return verification guides and tools. |

Allowed upload MIME types are JPEG, PNG, WebP, and MP4. Maximum upload size is 10 MB. Image content signatures are verified before analysis.

## Deployment

### Recommended: One Integrated Service

Deploy the whole repository as one Node web service on Render or Railway. This is the simplest fully integrated deployment: Express serves both `/api/*` and the static files in `frontend/` from the same origin, so the frontend automatically calls the deployed backend. No frontend URL change is required.

Live Render deployment: [https://trinetra-1-wjod.onrender.com](https://trinetra-1-wjod.onrender.com). Verify the API at [https://trinetra-1-wjod.onrender.com/api/health](https://trinetra-1-wjod.onrender.com/api/health).

1. Push the repository to GitHub: `https://github.com/supriya1306-ss/trinetra.git`.
2. In Render, create a **Web Service** and connect that repository and the `main` branch. Use the repository root as the root directory.
3. Set the build command to `npm install` and the start command to `npm start`.
4. Deploy. Open the service URL to use the frontend, then open `<service-url>/api/health` to verify the API.
5. Add optional environment variables `VISION_API_URL` and `VISION_API_KEY` only if you have a compatible model endpoint. Render provides `PORT`; do not hardcode it.

Railway follows the same setup: deploy the GitHub repository as a Node service, with `npm start` as the start command. The service listens on the platform-provided port.

### Optional: GitHub Pages Frontend + Hosted API

Use this only when the frontend must be hosted separately:

1. Deploy the backend to Render/Railway as above and copy its public HTTPS origin, for example `https://your-service.onrender.com`.
2. In `frontend/index.html`, update the GitHub Pages API assignment to that origin. Keep it inside the `.github.io` hostname check and before `app.js` loads.
3. Publish the contents of `frontend/` with GitHub Pages (for example, configure Pages to deploy that directory using a GitHub Actions workflow).
4. The backend already allows `https://supriya1306-ss.github.io`. For a custom Pages domain, add its exact origin to `FRONTEND_ORIGINS` on the backend, then redeploy it.
5. Visit the Pages site and verify its backend status indicator, text detection, and image analysis. Verify the backend separately at `<backend-origin>/api/health`.

The Pages build needs no Node backend code copied into it; it only needs the frontend files and the backend origin configured in its HTML. The default Pages override currently points to the existing Render service URL.

The hash index and reports are in memory, and uploaded files are temporary. They may not survive restarts or work consistently across multiple instances. Add a database and persistent object storage before relying on production data.

### Local Versus Deployed API URL

The frontend uses `window.__TRINETRA_API__ || window.location.origin`. The HTML override is active only on `*.github.io`; local development and a single-service deployment use the current origin automatically. When deploying the frontend to another static host, configure `window.__TRINETRA_API__` to the backend's HTTPS origin before loading `app.js`.

## Limitations and Roadmap

- The local image scores are explainable heuristics, not a trained or validated deepfake classifier. `confidence` is a rough indicator, not a statistical confidence interval.
- The external provider adapter requires a compatible API wrapper; provider output quality and calibration are outside this repository.
- Video frame analysis, C2PA verification, durable reports, and persistent duplicate tracking are not implemented.
- Next steps: evaluate a labeled image dataset, calibrate thresholds and confidence, integrate a versioned vision model, add C2PA provenance checks, and persist reports/hash records in a database.
