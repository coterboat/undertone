EXPORT c2db7239d9c9b5b01db527caec81f028

### F1 · impact: high · confidence: high · correctness

Location: `web/index.html:1693`; `bridge/spotify.mjs:159–196`.
Failure: After a user selects an album in Spotify, another project’s push or green CI triggers a DJ takeover. The user’s selection should remain; instead, the takeover replaces it.
Evidence: `land()` sends takeovers with `at: 'now'`. Ownership protection runs only inside the `at === 'end'` branch. Reproduction reported `yours=true`, then successfully played the replacement playlist.
Validation: Executed F1 in the shared reproduction below.
Fix class: Distinguish automatic DJ changes from explicit user takeovers; apply ownership protection to every automatic change.
assert: automatic mood changes preserve user picks ; repro: shared command, F1 ; evidence: `"yours":true,"replacementPlayed":true`

### F2 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:208–220`.
Failure: A requested song is observed playing, then ends without another track starting. If polling misses the final 1.5 seconds, the return playlist never starts. Its timer remains active indefinitely.
Evidence: Once `queue.seen` becomes true, every non-playing status returns before completion detection. The 30-second timeout applies only before the song is first observed.
Validation: Executed F2 below: observed the song at 198/200 seconds, then reported stopped playback.
Fix class: Track completion of an observed one-off across playback-state transitions, including natural termination without a next track.
assert: a completed one-off returns to its playlist ; repro: shared command, F2 ; evidence: `"returned":false,"queued":true,"activeTimers":1`

### F3 · impact: medium · confidence: high · reliability

Location: `bridge/spotify.mjs:201–224`; `bridge/spotify-connect.mjs:157–160`.
Failure: A boundary poll waits for status; Stop clears its queue; the old status response then reports a song near its end. The poll continues and calls `play(null)`. The real Connect driver throws, terminating the reproduction process.
Evidence: There is no generation or queue-validity check after `await status()`. With the real Connect driver and mocked HTTP responses, execution exited 1 with `TypeError: Cannot read properties of null (reading 'split')`, through `checkEnd` at line 224.
Validation: Executed that real-driver reproduction; F3 below independently demonstrates the null call.
Fix class: Bind each poll to a queue generation and discard stale work after asynchronous boundaries.
assert: Stop invalidates pending boundary polls ; repro: shared command, F3 ; evidence: `"playedAfterStop":[null]`

### F4 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:194–196`.
Failure: Playlist A’s response is delayed. Stop runs, playlist B succeeds, then A’s older response arrives. A subsequent requested song queues A as its return destination, although B is the newer selection. B is also incorrectly classified as the user’s external pick.
Evidence: Successful playlist responses update `list` without checking their captured `mine` against `turn`.
Validation: Executed F4 below with a delayed A response.
Fix class: Allow only the current generation’s successful response to update playback ownership and return destinations.
assert: stale responses cannot overwrite the latest playlist ; repro: shared command, F4 ; evidence: `"newerPlaylistMarkedYours":true,"returnsToOldPlaylist":true`

The shared reproduction is non-mutating:

```sh
node --input-type=module -e '
import { createSpotify } from "./bridge/spotify.mjs";
const uri = (k,c) => "spotify:"+k+":"+c.repeat(22);
const A=uri("playlist","a"), B=uri("playlist","b");
const M=uri("album","m"), T=uri("track","s");
function rig() {
  let tick;
  const r={plays:[], jobs:new Set()};
  r.state={ok:true,running:true,state:"playing",
    uri:uri("track","o"),context:A,position:30,duration:200};
  r.driver={
    state:async()=>({...r.state}),
    play:async u=>(r.plays.push(u),{ok:true}),
    pause:async()=>({ok:true})
  };
  r.s=createSpotify({driver:r.driver,timers:{
    setInterval:f=>(tick=f,r.jobs.add(f),f),
    clearInterval:f=>r.jobs.delete(f)
  }});
  r.tick=()=>tick();
  return r;
}
{
  const r=rig(); await r.s.play(A); r.state.context=M;
  const yours=(await r.s.status()).yours;
  await r.s.play(B,{at:"now"});
  console.log("F1",JSON.stringify({
    yours,replacementPlayed:r.plays.at(-1)===B}));
}
{
  const r=rig(); await r.s.play(A); await r.s.play(T);
  Object.assign(r.state,{uri:T,context:"",position:198});
  await r.tick(); await r.tick();
  Object.assign(r.state,{state:"stopped",uri:"",position:0,duration:0});
  for(let i=0;i<10;i++) await r.tick();
  console.log("F2",JSON.stringify({
    returned:r.plays.length>2,queued:!!r.s.health().queued,
    activeTimers:r.jobs.size}));
}
{
  const r=rig(); await r.s.play(A); await r.s.play(B,{at:"end"});
  let release;
  r.driver.state=()=>new Promise(resolve=>{
    release=()=>resolve({...r.state,position:199});
  });
  const pending=r.tick(); await r.s.pause();
  release(); await pending;
  console.log("F3",JSON.stringify({playedAfterStop:r.plays.slice(1)}));
}
{
  const r=rig(); let finish;
  r.driver.play=async u=>{
    r.plays.push(u);
    if(u===A) await new Promise(resolve=>finish=resolve);
    return {ok:true};
  };
  const old=r.s.play(A);
  await r.s.pause(); await r.s.play(B);
  r.state.context=B;
  finish(); await old;
  const yours=(await r.s.status()).yours;
  await r.s.play(T);
  console.log("F4",JSON.stringify({
    newerPlaylistMarkedYours:yours,
    returnsToOldPlaylist:r.s.health().queued===A}));
}
'
```

## Limitations

Inspected the export, callers, drivers, endpoints and relevant tests. All 15 targeted regression tests passed. Reproductions used in-memory devices and mocked HTTP; live Spotify, AppleScript, notifications and Claude deep-link behavior were not exercised. The full suite was not run because it writes temporary files. No files outside the export were read.
