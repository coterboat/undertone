EXPORT 63245b05c2a53581be79e50364ecd177

### F1 · impact: high · confidence: high · correctness

Location: [bridge/spotify.mjs:178](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-aruOpy/bridge/spotify.mjs:178)

Failure: Undertone plays playlist A and queues mood playlist B for the song’s end. The user then selects album M in Spotify. The next poll immediately replaces M with B.

Evidence: `yours` is checked when scheduling the change, but never when executing it. `checkEnd()` treats the user’s new track as the old song ending. The reproduction reported `yours: true`, then played B anyway.

Validation: The command below reproduces F1 and F2 with an in-memory driver.

```sh
node --input-type=module -e '
import {createSpotify} from "./bridge/spotify.mjs";
const u=(k,c)=>"spotify:"+k+":"+c.repeat(22),A=u("playlist","a"),B=u("playlist","b"),S=u("track","s");
for(const mode of [1,2]){
let tick,finish;const plays=[],state={ok:true,running:true,state:"playing",uri:u("track","o"),context:A,position:30,duration:200};
const s=createSpotify({driver:{state:async()=>({...state}),play:async x=>{plays.push(x);if(x===S)await new Promise(r=>finish=r);return {ok:true}}},timers:{setInterval:f=>(tick=f,1),clearInterval(){}}});
await s.play(A);
if(mode===1){await s.play(B,{at:"end"});Object.assign(state,{context:u("album","m"),uri:u("track","m"),position:1});console.log("F1 yours:",(await s.status()).yours);}
else{const pending=s.play(S);await s.play(B,{at:"end"});finish();await pending;Object.assign(state,{context:"",uri:S,position:1});}
await tick();console.log("F"+mode+" plays:",JSON.stringify(plays));
}'
```

Fix class: Bind automatic queued changes to playback ownership and cancel them when the user selects another context. Recheck ownership before dispatching the queued play.

assert: a later user pick cancels an automatic mood change ; repro: command above, mode 1 ; evidence: `"F1 yours: true"` followed by `"F1 plays: [\"spotify:playlist:aaaaaaaaaaaaaaaaaaaaaa\",\"spotify:playlist:bbbbbbbbbbbbbbbbbbbbbb\"]"`

### F2 · impact: medium · confidence: high · correctness

Location: [bridge/spotify.mjs:149](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-aruOpy/bridge/spotify.mjs:149), [bridge/spotify.mjs:169](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-aruOpy/bridge/spotify.mjs:169)

Failure: While the driver is still processing a one-off song request, a mood change arrives with `at: "end"`. Once Spotify reports the requested song, the first poll replaces it with the mood playlist—even at position one second.

Evidence: `queue.song` is established only after `D().play()` resolves. During that await, the mood change queues against the previous track and increments `turn`. The song request consequently skips establishing its protected continuation. The existing F1 test awaits the song request before changing mood, so it misses this window.

Validation: F1’s command, mode 2, holds the song’s driver response until after the mood request.

Fix class: Represent a pending one-off before awaiting the driver. An automatic mood change must update its continuation without invalidating or bypassing the pending song.

assert: mood changes wait until an accepted one-off finishes, including requests still in flight ; repro: command above, mode 2 ; evidence: `"F2 plays: [\"spotify:playlist:aaaaaaaaaaaaaaaaaaaaaa\",\"spotify:track:ssssssssssssssssssssss\",\"spotify:playlist:bbbbbbbbbbbbbbbbbbbbbb\"]"` at song position 1

### F3 · impact: medium · confidence: high · correctness

Location: [web/index.html:2276](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-aruOpy/web/index.html:2276)

Failure: Clear every mood playlist on the bridge, then open a browser retaining older playlist settings. Instead of accepting the bridge’s empty set, the page uploads its stale playlists and restores them globally.

Evidence: `spotLoadLists()` accepts the bridge’s set only when it has keys. It treats an intentionally saved `{}` like the initial `null`. Executing the extracted function with `{lists:{}}` and a stale local `lofi` entry produced a save containing that entry.

Validation: At `http://127.0.0.1:4747/`, retain a configured playlist in browser A. In browser B, clear all playlist fields and confirm `GET /spotify/lists` returns `{}`. Reload browser A and inspect its lists POST.

Fix class: Distinguish an uninitialized bridge (`null`) from an authoritative empty set (`{}`). Migrate browser settings only for the uninitialized state.

assert: every initialized bridge set wins, including an empty set ; repro: clear all playlists in browser B, then reload stale browser A ; evidence: `{"bridge":{},"page":{"lofi":"spotify:playlist:aaaaaaaaaaaaaaaaaaaaaa"},"posts":[{"lofi":"spotify:playlist:aaaaaaaaaaaaaaaaaaaaaa"}]}`

### F4 · impact: medium · confidence: high · data-loss

Location: [bridge/server.mjs:447](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-aruOpy/bridge/server.mjs:447)

Failure: A playlist update encounters a filesystem write failure. The bridge nevertheless publishes the new in-memory set and returns success. The settings appear saved until a restart restores the previous disk contents.

Evidence: The catch suppresses every write error, including `ENOSPC`, `EACCES` and I/O errors. An in-memory fault injection against the actual extracted `spotifyOp()` made `writeFileSync()` throw `ENOSPC`; the function returned `ok:true` and published the new set.

Validation: Inject `fs.writeFileSync = () => { throw new Error("ENOSPC") }` into `spotifyOp()`’s evaluation context, then call `spotifyOp({op:"lists",lists:{dusk:"spotify:playlist:bbbbbbbbbbbbbbbbbbbbbb"}})`.

Fix class: Persist through an atomic replacement before publishing or acknowledging the update. Return an observable failure when persistence fails, and display it in the page.

assert: a successful lists update is durable ; repro: fault-injected lists operation above ; evidence: `"disk write throws ENOSPC"` followed by `reply: {"ok":true,"lists":{"dusk":"spotify:playlist:bbbbbbbbbbbbbbbbbbbbbb"}}`

**Limitations**

Reviewed the exported files and packet; no files outside the export were read. The eight `spotify-request.test.mjs` tests passed. Reproductions used in-memory drivers and extracted functions. I did not run the full suite or filesystem-writing bridge/session tests, exercise real Spotify or Claude applications, or verify actual desktop session-record schemas. Git history, ignored files and media were unavailable.
