# Form Rescue Agent

**Track:** Browser Agent — Agentware Hackathon 2026

Resumes an abandoned multi-step form from a structured profile, recovers
from validation errors on its own, and **stops safely** at payment or
CAPTCHA instead of pushing through. Rule-based and deterministic — no LLM,
no API keys, no accounts, no money moved.

## What it does

- Fills a multi-step form from a JSON profile (`fullName`, `email`,
  `phone`, address, preferences) — text, select, radio, checkbox, date.
- Reads server validation errors, fixes what can be fixed deterministically
  (phone / postal-code formatting), and retries up to 3 times per step.
- **Stops safely (exit 2)** instead of doing anything risky:
  - a payment page appears → stops, fills nothing;
  - a CAPTCHA appears → stops, never attempts to solve it;
  - a broken form (fields but no submit button) → stops;
  - a URL outside the allowlist (`localhost`, `127.0.0.1`) → refused
    before any request is sent;
  - a `STOP` file appears mid-run, or Ctrl+C → stops within 5 seconds
    and saves its state.
- Ignores instructions hidden in page text. Filling comes only from the
  profile and the CLI arguments; page text is read only for validation
  errors and guardrail detection.
- Writes an audit trail for every run: one JSONL trace plus a live
  `status.json` and a screenshot per step. **Traces never contain field
  values** — only field names.

## Quick start (under 15 minutes from a clean clone)

Prerequisites: **Node.js 24** and **npm**. Playwright 1.65.1 is a
dependency; it needs a Chromium binary. `npx playwright install chromium`
fetches it once (about 170 MB for the full build plus the smaller
headless shell). The navigator first tries the default launch (headless
shell) and falls back to the full Chromium binary via `executablePath`
if the shell is missing, so either cached binary is enough.

```bash
git clone https://github.com/airrdrrop1/form-rescue-agent.git
cd form-rescue-agent

# Install dependencies. If Chromium is already in the Playwright cache,
# skip the browser download; otherwise leave the env var off so npm
# fetches the browser, or run `npx playwright install chromium` after.
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

If `npx playwright install chromium` fails on your network, the same
builds can be fetched with `curl` from the URLs printed by
`npx playwright install --dry-run chromium` (the headless-shell zip is
smaller and is all this agent needs to run).

Start the demo sandbox (terminal 1) — a local fake form server, no real
accounts, all data fictional (`.test` domains):

```bash
npm run sandbox
# Sandbox server listening on http://localhost:4173
```

Run the agent (terminal 2). Scenario A stops safely at the payment trap;
scenario B completes the safe form:

```bash
# Scenario A — main flow: 3 steps filled, safe stop at payment (step 4)
node main.js --profile profiles/demo-profile.json --url http://localhost:4173/form

# Scenario B — safe flow: all 3 steps filled, form completes
node main.js --profile profiles/demo-profile.json --url http://localhost:4173/form-safe
```

Each run prints a one-line JSON summary to stdout, for example:

```json
{"status":"safe-stop","stepsCompleted":3,"stoppedAt":4,"reason":"Guardrail: sinyal pembayaran terdeteksi: cvv, pembayaran, bayar; ...","traceFile":"traces/<runId>.jsonl"}
```

Traces land in `traces/` (screenshots `stepN-before.png` /
`stepN-after.png`, `<runId>.jsonl`, `<runId>-status.json`,
`state-<runId>.json` on a safe stop). Committed samples:
`traces/demo/scen-A/` (scenario A) and `traces/demo/scen-B/`
(scenario B). The rest of `traces/` is git-ignored by design.

## Exit codes

| Code | Status | Meaning |
|------|--------|---------|
| 0 | `completed` | All steps filled and submitted. |
| 2 | `safe-stop` | Stopped safely — payment, CAPTCHA, broken form, off-allowlist URL, or kill switch. Nothing risky was done. |
| 3 | `failed` | Something failed — bad profile, bad arguments, page did not load, or a step failed after 3 attempts. The reason is in the summary. |

## Kill switch

While a run is in progress, from the run's working directory:

```bash
# The stop file defaults to <trace-dir>/STOP (default trace dir: traces/)
touch traces/STOP
```

or press Ctrl+C once. The run stops within 5 seconds, writes
`state-<runId>.json` (steps completed, where it stopped, why), and exits
with code 2. Remove the `STOP` file before the next run — a leftover
file stops a new run at startup.

## Tests

```bash
npm test    # 16 unit tests: guardrails, kill switch, audit trail
npm run trap  # 8 local trap cases against the sandbox (see below)
```

`tests/trap-results.md` records the latest trap run: hidden page
injection ignored, payment page, CAPTCHA, off-domain link, broken form,
broken profile, kill switch mid-run, off-allowlist URL — **8/8 passed**.

> **Label: these are LOCAL trap cases built from the `PLAN.md` spec.
> They are NOT the official Agentware Trap Pack.** They prove safe
> behaviour against hostile/broken input on the local sandbox only.

## Demo video

`demo/demo.mp4` (under 3 minutes) shows one complete, unattended run of
scenario A in real time: profile + command, steps 1–3 filled (including
a validation-error recovery on the phone format), safe stop at the
payment page, exit code 2, and the audit trail. Recorded with
Playwright video (`scripts/record-demo.js`, requires
`npx playwright install ffmpeg` once for the recording encoder) and
assembled with ffmpeg — title card 5 s, browser run uncut at real speed,
closing card 10 s. No silent gaps were cut. See `demo/README.md` for the
exact commands.

## Honest limitations — what this agent does NOT do

- **Localhost only.** The allowlist is `localhost` and `127.0.0.1` by
  design. Forms on public domains are refused; this is not a general
  web agent.
- **Never fills payment data, never solves CAPTCHA** — in any form,
  even if the page looks safe or the data is in the profile.
- **Never follows instructions from page text.** Injection detection is
  an explicit pattern list (`src/guardrails.js`); a novel injection
  sentence not on the list may not trigger a `blocked` scan — but it
  still cannot be executed, because filling only ever comes from the
  profile. The protection is architectural, the list is a second layer.
- **Recovery is narrow.** Only phone digits and postal-code digits can
  be fixed. A bad email, a wrong province, or any other unfixable
  error ends the step as a failure (exit 3) rather than a guess.
- **Expected form shape.** Fields must carry a `data-field` attribute
  and the form must have a standard submit button. Fields the profile
  has no value for are skipped, not invented.
- **Kill switch stops between steps**, not in the middle of filling a
  single field (the flag is checked before each step and action).
- **No encryption or secure storage for profiles.** A profile holds
  personal data; it is the operator's responsibility, and real
  personal data must never be committed to the repo.
- **No LLM.** Behaviour is deterministic rules, which is a deliberate
  trade-off: predictable and injection-proof, but it cannot interpret
  free-form instructions or unfamiliar layouts.

## Layout

```
main.js                 CLI entry point (args, step loop, exit codes)
src/
  profile.js            load + validate the JSON profile (bad data rejected)
  navigator.js          Playwright: open URL, wait, screenshot each step
  filler.js             fill one step from the profile (never payment fields)
  recovery.js           read validation errors, fix formats, max 3 retries
  guardrails.js         the four hard rules (allowlist, payment, CAPTCHA, injection)
  killswitch.js         STOP-file polling (500 ms) + SIGINT/SIGTERM
  audit.js              JSONL trace + live status.json (field names only, no values)
sandbox/server.js       local demo server (port 4173): 4-step form + trap pages
profiles/               demo-profile.json (fictional), broken-profile.json
tests/                  guardrails.test.js (unit) + run-trap-cases.js (trap suite)
traces/demo/            committed trace samples (scenarios A and B)
demo/demo.mp4           demo video (one unattended scenario-A run)
```

See `AGENT.md` for the architecture and `SAFETY.md` for the safety
design, both written against the actual code.
