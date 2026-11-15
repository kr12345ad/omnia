# Bundled UI sounds

`progress_loop.wav` is the looping "transcribing" cue for voice input. It is
copied into the renderer by Vite's `publicDir` for every platform build
(macOS, Linux, Windows); the app resolves it from the renderer origin, never
from a machine-specific path.
