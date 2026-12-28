# Voice input on the boards (owner-approved fix 2026-12-25)

Branch: `claude/voice-input-fix` (from main ae2a5f53).

## The problem
The microphone button in the board's typing box recorded fine, but every voice note came back "Voice note could not be
transcribed." Chrome labels its recordings `audio/webm;codecs=opus`. The transcription step names the file from that
label, did not recognise the `;codecs=…` part, and sent the file as `audio.audio`, which OpenAI's transcription refuses.

## The fix
One line in `server/_core/voiceTranscription.ts`: the part after `;` is ignored when naming the file. Plain labels
(`audio/webm`, `audio/mpeg`, `audio/wav`, …) are named exactly as before, so the other user of this step (call
recordings arriving by webhook) is unchanged.

## Restrictions (✅ you asked · ⚠️ my choice)
- ✅ Fix the voice input on the boards.
- ⚠️ Nothing else changed: same button, same text filled into the typing box, no screen change.

## Production-visible changes
None beyond voice notes now transcribing. No database change, no texts, no settings, no scheduled jobs.

## Tests run
- New offline test `server/voiceTranscriptionMime.test.ts` (2 tests, fake download and fake transcription service):
  fails without the fix, passes with it.
- Nearby tests (Command Chat actions, Command Chat board, protected-file fingerprints): same results as main.
- Type check: 580, same as main.
- Not checked: a real transcription (it needs the live key). Please try one voice note after release.

## Release (owner, on the Mac)
Main was ae2a5f53 when this was prepared. If main has moved, tell Claude first.

```bash
cd ~/leadflow-railway
```

```bash
git fetch origin
```

```bash
git checkout -B claude/voice-input-fix origin/claude/voice-input-fix
```

```bash
scripts/push-main-safe.sh ae2a5f53e856039165b4ba055c76c47633f3804d pre-production-20261225-voice-input-fix
```

## Rollback
- **Code:** redeploy the `pre-production-20261225-voice-input-fix` tag the usual way.
- **Database:** nothing to undo.
