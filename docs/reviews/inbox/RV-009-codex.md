EXPORT 9b5b04a3bd9308919a36a4fa9b5c2983

### F1 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:143–145,169–177`; caller: `web/index.html:1686`.

Failure: Request a song, then queue a mood playlist while Spotify still reports the previous track. When Spotify reports the requested song, the playlist starts immediately, interrupting it.

Evidence: The mood change replaces the pending song identity with the stale status URI and sets `seen=true`. The requested song then satisfies `changed`. Reproduction started playlist B at position 2 of 200 seconds.

Validation: Shared command below, case F1.

Fix class: Preserve the pending requested song’s identity and observation state when changing its destination playlist.

assert: a deferred mood change waits for the requested song’s end ; repro: shared command, F1 ; evidence: `"playlistBPlayed":true,"position":2`

### F2 · impact: medium · confidence: high · reliability

Location: `bridge/spotify.mjs:153–155`; `pause()` and `switching()`.

Failure: Stop while the song’s driver call is pending. Stop clears the queue, but the earlier request subsequently completes and creates another return timer.

Evidence: After awaiting both Stop and the pending request, playback was paused but the playlist remained queued with one active timer. There is no cancellation check after the awaited driver call.

Validation: Shared command below, case F2.

Fix class: Invalidate outstanding playback operations on Stop, target changes, and replacement requests; check that identity before installing timers.

assert: a cancelled request cannot recreate pending playback ; repro: shared command, F2 ; evidence: `"paused":true,"queued":true,"timers":1`

### F3 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:166–171`.

Failure: Spotify accepts a request but never starts the song, leaving the device paused or stopped. The pending playlist survives beyond 30 seconds.

Evidence: The non-playing return precedes the expiry check. After advancing the injected clock to 40 seconds and polling, the playlist and timer remained. The acceptance test covers only a continuously playing device.

Validation: Shared command below, case F3.

Fix class: Expire an unobserved request independently of playback state.

assert: a song never observed playing leaves no pending return after 30 seconds ; repro: shared command, F3 ; evidence: `"elapsedMs":40000,"queued":true,"timers":1`

### F4 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:152–155`.

Failure: Successfully play playlist A, attempt playlist B and receive an error, then request a song. When the song ends, the bridge starts B instead of returning to A.

Evidence: `list` is assigned even when `D().play()` returns `{ok:false}`. The reproduction returned 404 for B’s initial attempt and subsequently demonstrated B being selected at the song’s end.

Validation: Shared command below, case F4.

Fix class: Update the remembered return destination only after a successful playlist start; keep pending destinations separate.

assert: a failed playlist request cannot replace the last successfully played playlist ; repro: shared command, F4 ; evidence: `"failedStatus":404,"returnedToFailedB":true`

The following non-mutating command reproduces all four cases from the export root:

```sh
node --input-type=module -e '
import {createSpotify} from "./bridge/spotify.mjs";
const A="spotify:playlist:"+"a".repeat(22), B="spotify:playlist:"+"b".repeat(22);
const SONG="spotify:track:"+"s".repeat(22), OLD="spotify:track:"+"o".repeat(22);
function rig() {
  let time=0, id=0; const jobs=new Map(), plays=[];
  const state={ok:true,running:true,state:"playing",uri:OLD,context:A,position:30,duration:200};
  const driver={name:"fake",state:async()=>({...state}),
    play:async u=>(plays.push(u),{ok:true}),
    pause:async()=>(state.state="paused",{ok:true})};
  const s=createSpotify({driver,now:()=>time,timers:{
    setInterval:f=>(jobs.set(++id,f),id),clearInterval:i=>jobs.delete(i),
    setTimeout:()=>1,clearTimeout(){}}});
  return {s,driver,state,plays,jobs,
    tick:async ms=>{time+=ms; for(const f of [...jobs.values()]) await f();}};
}
{
  const r=rig(); await r.s.play(A); await r.s.play(SONG);
  await r.s.play(B,{at:"end"});
  Object.assign(r.state,{uri:SONG,context:"",position:2}); await r.tick(2000);
  console.log("F1",JSON.stringify({playlistBPlayed:r.plays.at(-1)===B,position:2}));
}
{
  const r=rig(); await r.s.play(A); let finish;
  r.driver.play=async()=>{await new Promise(f=>finish=f);return {ok:true};};
  const pending=r.s.play(SONG); await Promise.resolve(); await r.s.pause();
  finish(); await pending;
  console.log("F2",JSON.stringify({paused:r.state.state==="paused",queued:r.s.health().queued===A,timers:r.jobs.size}));
}
{
  const r=rig(); await r.s.play(SONG); r.state.state="paused"; await r.tick(40000);
  console.log("F3",JSON.stringify({elapsedMs:40000,queued:r.s.health().queued===A,timers:r.jobs.size}));
}
{
  const r=rig(); await r.s.play(A);
  r.driver.play=async()=>({ok:false,status:404}); const failed=await r.s.play(B);
  r.driver.play=async u=>(r.plays.push(u),{ok:true}); await r.s.play(SONG);
  Object.assign(r.state,{uri:SONG,context:""}); await r.tick(2000);
  r.state.position=199; await r.tick(2000);
  console.log("F4",JSON.stringify({failedStatus:failed.status,returnedToFailedB:r.plays.at(-1)===B}));
}
'
```

### Limitations

Read no files outside the export. The three acceptance tests and nine selected existing unit tests passed. Reproductions used injected drivers and clocks; real Spotify playback and the full `npm test` gate were not run. Git history, ignored files, media, and the review trail were unavailable.
