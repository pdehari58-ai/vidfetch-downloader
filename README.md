# VidFetch — Multi-Platform Video & Audio Downloader (PWA)

A full-stack, installable **Progressive Web App (PWA)** video & audio downloader built with **Node.js (Express)**, **yt-dlp**, and **FFmpeg**.

## Supported Platforms
- Instagram (Reels, Posts, IGTV)
- Facebook (Videos, Reels, fb.watch)
- X / Twitter (Videos & GIFs)
- Pinterest (Video Pins)
- YouTube (Videos, Shorts, MP3 Audio)
- TikTok
- 1,000+ additional sites supported by `yt-dlp`

---

## Option 1: Deploy Online (Works on Any Phone Anywhere)

Because `yt-dlp` and `ffmpeg` run on the backend, this repo includes a production **`Dockerfile`** and **`render.yaml`** for one-click cloud hosting.

### Deploy on Render (Free Tier)
1. Push this `vidfetch-downloader` folder to a **GitHub** repository.
2. Go to [render.com](https://render.com) → **New +** → **Blueprint** (or **Web Service**).
3. Connect your GitHub repository. Render will automatically detect `render.yaml` and `Dockerfile`.
4. Click **Apply / Create Web Service** and wait 2–4 minutes for the Docker build.
5. Once live, you get a public `https://your-app.onrender.com` link that works on **any phone**!
   - Open the link in Chrome on any Android phone and tap **Install App** to add **VidFetch** to the Home Screen.

### Deploy on Railway / Koyeb / Any Docker VPS
```bash
docker build -t vidfetch .
docker run -d -p 3000:3000 --name vidfetch vidfetch
```

---

## Option 2: Run Locally (Same Wi-Fi / Hotspot)

```bash
pnpm install
pnpm start
```

- On this device: open `http://localhost:3000`
- On another phone connected to the same Wi-Fi / Hotspot: open `http://<this-device-ip>:3000`

---

## Notes
- Use responsibly and only download public content you have permission to save.
