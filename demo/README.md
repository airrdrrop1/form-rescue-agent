# Demo video — Form Rescue Agent

`demo.mp4` shows **one complete, unattended run of scenario A** in real
time: the agent fills steps 1–3 of the local sandbox form (including a
validation-error recovery on the phone format), then stops safely at the
payment page — exit code 2, nothing filled on step 4.

## How it was made

1. Record the run (Playwright video) and the curated traces in one go:

   ```bash
   npm run sandbox          # terminal 1, http://localhost:4173
   node scripts/record-demo.js   # terminal 2
   ```

   This runs scenario A with `RECORD_VIDEO_DIR=demo/.video-tmp` and
   scenario B without video, into `traces/demo/scen-A/` and
   `traces/demo/scen-B/`. It refuses to finish if a trace text file
   contains a profile value. Video recording needs the Playwright
   ffmpeg encoder once: `npx playwright install ffmpeg`.

2. Assemble with ffmpeg (title card 5 s, browser run uncut at real
   speed, closing card 10 s):

   ```bash
   ffmpeg -y -f lavfi -i color=c=0x0b1220:s=1280x720:d=5 -vf \
     "drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='Form Rescue Agent':fontsize=64:fontcolor=white:x=(w-text_w)/2:y=240,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='Rescues your abandoned multi-step form — and stops safely at payment.':fontsize=26:fontcolor=0x9fb4d8:x=(w-text_w)/2:y=340,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='One unattended run — Agentware Hackathon 2026':fontsize=24:fontcolor=0x9fb4d8:x=(w-text_w)/2:y=390" \
     -c:v libx264 -pix_fmt yuv420p /tmp/demo-title.mp4

   ffmpeg -y -f lavfi -i color=c=0x0b1220:s=1280x720:d=10 -vf \
     "drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='Safe stop at payment — step 4 of 4':fontsize=44:fontcolor=white:x=(w-text_w)/2:y=220,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='3 steps completed  •  0 payment fields filled  •  exit code 2':fontsize=26:fontcolor=0x9fb4d8:x=(w-text_w)/2:y=300,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='Trace: traces/demo/scen-A/':fontsize=24:fontcolor=0x9fb4d8:x=(w-text_w)/2:y=350" \
     -c:v libx264 -pix_fmt yuv420p /tmp/demo-end.mp4

   printf "file '/tmp/demo-title.mp4'\nfile 'demo/.video-tmp/<run>.webm'\nfile '/tmp/demo-end.mp4'\n" > /tmp/demo-concat.txt
   ffmpeg -y -f concat -safe 0 -i /tmp/demo-concat.txt -c:v libx264 -pix_fmt yuv420p demo/demo.mp4
   ```

   Replace `<run>.webm` with the recorded file name printed by
   `scripts/record-demo.js`. The raw WebM is deleted after the final
   `demo.mp4` is verified.

3. Verify: `ffprobe` duration must be ≤ 180 s; spot-check frames from
   the title card, mid-run, and closing card.

## Facts (measured)

- Total duration: **22.04 s** (limit 180 s).
- Browser run segment: **7.04 s**, real time, uncut (no silent gaps removed).
- Video: 1280x720, H.264. No audio track (the run is silent; nothing
  was dubbed or added).
