// Spotify: your Spotify app plays the music (the bridge drives it, bridge/spotify.mjs) and the Synth
// engine plays only what tells you something: each session's call, the sour notes, the asks. The
// conductor keeps undertone's own band (pad, bass, drums, the styles, tool-call notes) out of it, turns
// Spotify down under each signal, and picks each mood's playlist (index.html, "Spotify as the band").

window.UndertoneEngines.add({
  id: 'spotify',
  label: 'Spotify',
  blurb: 'Your Spotify app plays the music, a playlist for each mood; undertone keeps the calls, sour notes and asks on top and turns Spotify down under them.',
  local: true,
  spotify: true,
  create() {
    const synth = window.UndertoneEngines.get('synth').create()
    const eng = {
      async init(io) {
        const r = await fetch('/spotify').then((x) => x.json()).catch(() => ({ ok: false, error: 'the bridge did not answer' }))
        if (!r.ok) throw new Error(r.error || 'Spotify is not reachable')
        await synth.init(io)
      },
    }
    // Everything else is the Synth's (the conductor never sends the band's parts here)
    for (const k of Object.keys(synth)) if (k !== 'init') eng[k] = (...a) => synth[k](...a)
    return eng
  },
})
