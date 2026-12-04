# Human checklist

Things only you can do, in order. None of them blocks the build. Commands are for PowerShell in the repo root (`C:\Users\aleja\Documents\projects\ghostband`).

## 1. Listen to the demo (5 min)
The agent can't hear. Open the app and judge the mix by ear.
```powershell
npm.cmd run dev
```
Open http://localhost:5173/#/demo, press Play in Jam. Check: levels feel balanced, nothing clips, the lead and pad are pleasant, the ending fades cleanly. If something is off, the levels are in `scripts/generate_demo.py` (`level = {...}` and `wet = {...}` near the end of `render()`); regenerate with `npm.cmd run demo:generate` and run `npm.cmd run verify`.

## 2. Test with the Arturia MiniLab 3 (15 min)
This is the one piece nothing automated covers (the real Web MIDI adapter).
1. Plug in the MiniLab 3, then open http://localhost:5173/#/demo in **Chrome or Edge**. Allow MIDI when the browser asks.
2. The header chip should show the device name (green dot). Settings → MIDI keyboard lists it.
3. Jam: play keys. The piano sounds immediately and the on-screen keys light up. Try soft and hard notes (velocity).
4. Adaptive: press Play. The band waits for Am. Play A–C–E anywhere on the keyboard: it starts. Don't play at the next change: the band stops at F and shows *"Your band is waiting for you."* Play a wrong chord (keeps waiting, "Not that one"), then F–A–C: it comes back from the change.
5. **Unplug the MiniLab while waiting.** The band keeps waiting and shows "MIDI device disconnected…". Click the on-screen keys A, C, E (or play on the computer keyboard): it continues. Plug it back in: the chip shows it again without reloading.
6. Hold a chord and Alt-Tab away: no note should stick.
7. Settings → Latency shows base/output latency. If notes feel late, try "Interactive" (default) and note the numbers.
Write anything odd into `docs/STATUS.md` under "Hand checks".

## 3. Confirm the Kiro hooks load (DONE 4 Dec: 4 hooks, playwright MCP running)
The hooks were created mid-session, so they were never seen firing inside Kiro.
```powershell
kiro-cli chat --resume
```
Then type `/hooks` and `/config`. Expect four hooks (`engine-unit-tests-on-save`, `lint-and-typecheck-typescript-on-save`, `python-lint-and-fast-tests-on-save`, `verify-before-turn-ends`), the agent `engine-reviewer`, and four steering files. Record the result in `docs/KIRO_USAGE.md` ("Hooks → Confirmation status").

## 4. Add the Playwright MCP server (DONE 4 Dec; check it with `/mcp` in step 3)
The agent was blocked from writing `.kiro/settings/mcp.json`. To add it, create that file with:
```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": ["-y", "@playwright/mcp@latest", "--viewport-size", "1440,900", "--output-dir", "screenshots/tmp"],
      "timeout": 120000
    }
  }
}
```
If `npx` doesn't start in Kiro on Windows, use `"command": "cmd", "args": ["/c", "npx", "-y", "@playwright/mcp@latest", ...]`. Check with `/mcp`. Only claim MCP use in the write-up if it was actually used.

## 5. Save the Kiro session archive as evidence
In the Kiro CLI session that built the project:
```
/chat save docs/kiro-sessions/ghostband-build.zip
```
(add `-f` to overwrite). Commit it:
```powershell
git add docs/kiro-sessions; git commit -m "Kiro CLI session archive"; git push
```

## 6. Hosting
Done on 3 Dec 2026.

**Frontend (GitHub Pages):** https://alejandroferiagonzalez.github.io/ghostband/
1. GitHub → repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. **Actions → Deploy to GitHub Pages → Run workflow** with base path `/ghostband/` and backend URL `https://ghostband-backend-245581455688.us-central1.run.app`. From a terminal:
   ```powershell
   gh workflow run pages.yml -f base_path=/ghostband/ -f api_base_url=https://ghostband-backend-245581455688.us-central1.run.app
   ```
   The backend URL is baked in at build time, so re-run this whenever it changes. Run it from PowerShell: Git Bash rewrites `/ghostband/` into a Windows path (`/Program Files/Git/ghostband/`) and the site loads blank; there, prefix the command with `MSYS_NO_PATHCONV=1`.
3. Open the site, press **Try the demo**, switch to Adaptive, press Play: the band should wait for Am.

**Backend (Google Cloud Run):** https://ghostband-backend-245581455688.us-central1.run.app
Project `ghostband`, region `us-central1`, service `ghostband-backend`. Built from `backend/Dockerfile` by Cloud Build (`backend/.gcloudignore` keeps `data/` and `.venv/` out of the upload). Redeploy from `backend/`:
```powershell
gcloud run deploy ghostband-backend --source . --project ghostband --region us-central1 --port 8000 --cpu 4 --memory 8Gi --no-cpu-throttling --cpu-boost --min-instances 0 --max-instances 1 --concurrency 80 --timeout 300 --allow-unauthenticated --set-env-vars "GHOSTBAND_CORS_ORIGINS=https://alejandroferiagonzalez.github.io,GHOSTBAND_MAX_UPLOAD_MB=30"
```
- `--max-instances 1` is required: song state lives on the instance's disk.
- `--no-cpu-throttling` keeps the worker thread running between polling requests.
- `GHOSTBAND_MAX_UPLOAD_MB=30` stays under Cloud Run's 32 MiB request limit.
- First deploy in a new project: grant the default compute service account `roles/run.builder`, or Cloud Build fails with PERMISSION_DENIED.
- Check: `Invoke-WebRequest https://ghostband-backend-245581455688.us-central1.run.app/api/health`.

Put both URLs in the Devpost form.

The static build was smoke-tested locally with `frontend/e2e/hosted.spec.ts` (see the commands at the top of that file).

## 7. Make sure the repo is public
GitHub → Settings → General → Danger zone → Change visibility → Public. Check that GitHub shows "MIT license" on the repo page and that the `.kiro/` folder is visible.

## 8. Record the video (under 3 minutes)
**Close every other GhostBand tab or browser first** (including any automation browser): Web MIDI sends each note to all of them, and you will hear the instrument twice.
Follow `docs/VIDEO_SCRIPT.md`. Use only the demo music (Lantern Hollow) and, for the upload shot, the excerpt `backend/data/e2e-upload.wav` or a mix you made yourself. No commercial songs anywhere in the video.
- Before recording, process the upload once so the cut is honest: `npm.cmd run backend`, `npm.cmd run dev`, upload, wait for "ready".
- Screen-record at 1440×900 or 1920×1080; record the MiniLab audio and the system audio.
Upload to YouTube or Vimeo as public or unlisted.

## 9. Devpost submission (before Fri 4 Dec 2026, 22:00 UTC)
Draft text is in `docs/DEVPOST.md`. You need: repo URL, hosted URL, video URL, category **Frankenstein**, the Kiro write-up (section in `DEVPOST.md`, built from `docs/KIRO_USAGE.md`).

## 10. Optional: build the backend container locally
Cloud Build builds it for the hosted backend (section 6); this is for running the container on your own machine.
```powershell
docker build -t ghostband-backend backend
docker run -p 8000:8000 -e GHOSTBAND_CORS_ORIGINS=http://localhost:5173 ghostband-backend
```
Then `Invoke-WebRequest http://localhost:8000/api/health`.
