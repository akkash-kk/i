# AgentCall CRM

An AI voice agent on your own SIP line, with a small CRM. React + Vite UI, Node server.

## Run it (Windows, Mac or Linux)

1. Install Node.js 20 or newer from https://nodejs.org
2. Unzip, open a terminal in the folder, then:

       npm install
       npm start

3. Open http://localhost:8787

On Windows you can double-click `start.bat` instead.

## Set up, in this order

1. **API keys** - create a key at https://aistudio.google.com/apikey, add it, press Test.
2. **AI agent** - name, voice, language, and your business details (about, services, pricing, FAQs).
3. **Phone** - press "Test the agent with my microphone" and talk to it. No phone line needed.
4. **Phone line** - enter your SIP server, username and password (same as MicroSIP, including **SIP proxy** if you have one, as BSNL FTTH does). Close MicroSIP if it uses the same account.
5. **Phone** - type a number and press "Call with agent". Incoming calls are answered automatically.

## BSNL FTTH VoIP (same as MicroSIP)

Everything is already filled in from your MicroSIP account: server and domain `tn.ftthvoip.bsnl.in`, proxy `10.187.10.200`,
username/login `914651243734`, UDP, public address Auto (empty), source port 5060, refresh 300, keep-alive 15, RTP 4000-4100, G.711 A-law and u-law.
Open **Phone line**, type only your **password**, press **Save and connect**.
**Fully quit MicroSIP first** (also from the tray). With the same account, whichever app registered last gets the incoming calls.
If a call fails, open **Phone line > Line log**, press Copy and send it. It shows every SIP message and what the AI did.

## Call recording

On by default. **Phone line > Call recording** lets you switch it off or choose the folder (default: `recordings` next to this app).
Each phone call is saved as one stereo WAV file, named like `2026-12-13_14-05-22_in_919876543210_ab12cd34.wav`
(left channel = caller, right channel = agent). Recording starts when the call is answered. Play it in **Call history**.
Browser test calls are not recorded. Tell callers that calls are recorded and follow the consent rules that apply to you.

## Agent language

**AI agent > How the agent speaks** is set to **Chennai Tanglish** (modern Chennai Tamil mixed with English, polite).
Other choices: spoken Tamil, Hinglish, English. Greetings you already edited are kept; edit them to change the opening line.

## Auto call

**Auto call** rings a list you choose, one person at a time.

1. Pick a group (stage, follow-up due, never called) or tick people one by one.
2. Set the pause between calls (random, 45 to 300 seconds to begin with) and the calling hours (within 09:00 to 21:00).
3. Press **Start calling**. Pause, resume or stop at any time. A call already in progress is not cut off.

It skips Do Not Call contacts, gives up ringing after 45 seconds, pauses after 3 line or AI failures in a row, and never restarts by itself after the app is closed. Keep the computer awake while it runs.

## What it does

- Outgoing and incoming calls, one at a time, with live transcript and hang up
- Agent books appointments (no double booking), saves lead details, sets follow-ups, honours do-not-call, ends the call
- CRM: contacts, CSV import, pipeline board, appointments, call history with AI summary
- Many API keys with automatic switching, including in the middle of a call

## Limits

- SIP over **UDP** with **G.711** only. No TLS/SRTP, no WebRTC-only providers, no mobile SIM.
- Tested against Asterisk 20 and a fake IMS-style server (PRACK, early media, Record-Route, session refresh) with a stand-in for Gemini. Not yet tested with a real Gemini key.
- One call at a time.
- Runs on this computer only (localhost). Keep the PC on and awake to receive calls.
- Keys and SIP password are stored unencrypted in `data/db.json`. Do not share that folder.

## About backup keys

Google applies limits per project, not per key. A backup key only adds capacity if it is from a separate
project. Check Google's API terms. For real business use, enable billing on one project.

## Rules for business calling (India)

Call only people who consented, respect DND, use a licensed telecom/SIP provider, and follow TRAI rules.
The agent is instructed to say it is an AI if asked.

## Problems

| Symptom | Check |
|---|---|
| Server did not answer | Server name, port, firewall (allow Node.js on private and public networks) |
| Wrong username or password | Try the "Auth ID" field if your provider gave one |
| Call connects but no sound | Firewall blocking UDP, or strict router NAT |
| 488 / no common codec | Enable G.711 A-law or u-law at the provider |
| Gemini rejected the setup | Model name on the AI agent page |

Set the environment variable `SIP_DEBUG=1` to print SIP messages.

## Developing

`npm run server` and `npm run web` in two terminals (UI on http://localhost:5173).
`npm run test:sip` runs the IMS-style call test (any OS, no extra software). `npm test` runs the Asterisk test; needs Linux with Asterisk installed.
