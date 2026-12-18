EXPORT 4ba1dbec86cb6b90aa72a09c115a955a

### F1 · impact: high · confidence: high · correctness

Location: [bridge/spotify.mjs:88](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-KWiYf8/bridge/spotify.mjs:88), lines 120, 159 and 206.

Failure: On the Mac driver, start undertone’s playlist, manually select an album in Spotify, then trigger a mood change. The manual selection should survive. Instead, undertone queues and starts its playlist.

Evidence: `yours()` requires `s.context`, but `macDriver.state()` never supplies it. Both ownership checks therefore always allow replacement on this supported driver.

Validation: Ran the actual Mac driver with an injected AppleScript response and manually advanced its polling callback:

```sh
node --input-type=module -e '
import {createSpotify,macDriver} from "./bridge/spotify.mjs";
let tick,pos=30; const plays=[];
const s=createSpotify({
  driver:macDriver({platform:"darwin",run:async x=>
    x.includes("set out to")
      ? ["playing",80,"Manual album song","Artist","spotify:track:"+"m".repeat(22),pos,200].join("\t")
      : (plays.push(x.match(/play track "([^"]+)"/)?.[1]),"")
  }),
  timers:{setInterval:f=>(tick=f,1),clearInterval(){}}
});
const u=c=>"spotify:playlist:"+c.repeat(22);
await s.play(u("a"));
console.log("yours", (await s.status()).yours);
console.log(await s.play(u("b"),{at:"end"}));
pos=199; await tick(); console.log(plays);
'
```

Fix class: Supply ownership evidence for every supported driver; missing context must not establish that undertone owns the current selection.

assert: manual selections survive automatic mood changes on every driver ; repro: command above ; evidence: `"yours false"`, `"{ ok: true, queued: true }"`, followed by playback of playlist B.

### F2 · impact: medium · confidence: high · reliability

Location: [web/index.html:2177](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-KWiYf8/web/index.html:2177), particularly line 2184.

Failure: Press Play while Spotify already has the mood’s playlist selected, then press Stop before the status request finishes. The delayed response sends Resume after Pause. The page remains stopped while Spotify resumes.

Evidence: `spotStart()` awaits network requests without checking whether Stop invalidated the operation. Its resume branch bypasses the `S.playing` guard in `spotForMood()`.

Validation: Executed the actual `spotStart()` and `stop()` functions in a VM with a deferred status response:

```sh
node --input-type=module -e '
import fs from "node:fs"; import vm from "node:vm";
const h=fs.readFileSync("web/index.html","utf8"),posts=[];
let done; const uri="spotify:playlist:"+"a".repeat(22);
const c=vm.createContext({
  SPOT:{on:true},
  S:{playing:true,moodKey:"lofi",deck:{next:null},drive:{phase:"off"}},
  spotLoadLists:async()=>{},spotListFor:()=>uri,spotUri:x=>x,
  fetch:()=>new Promise(r=>done=()=>r({json:async()=>({ok:true,context:uri})})),
  spot:async b=>(posts.push(b),{ok:true}),
  spotPoll(){},setTimeout(){},wall:()=>0,applyLevel(){},setPlayUi(){}
});
vm.runInContext(h.slice(h.indexOf("async function spotStart()"),h.indexOf("function spotSay(")),c);
vm.runInContext(h.slice(h.indexOf("function stop()"),h.indexOf("function setPlayUi()")),c);
const p=vm.runInContext("spotStart()",c);
for(let i=0;i<10&&!done;i++) await Promise.resolve();
vm.runInContext("stop()",c); done(); await p;
console.log("playing",c.S.playing,"operations",posts);
'
```

Fix class: Invalidate pending starts on Stop and engine/target changes, and verify that generation before issuing playback commands after awaits.

assert: Stop prevents an earlier pending Play from resuming playback ; repro: command above ; evidence: `"playing false operations [ { op: 'pause' }, { op: 'resume' } ]"`.

### F3 · impact: medium · confidence: high · reliability

Location: [bridge/spotify.mjs:210](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-KWiYf8/bridge/spotify.mjs:210).

Failure: Play a requested song, then have Spotify reject its return to the playlist—for example with HTTP 429. The return silently disappears: no retry remains and status reports success with no queue.

Evidence: `checkEnd()` clears the queue and timer before calling `play()`. A returned failure only prevents assignment to `list`; it is neither retained nor exposed.

Validation: Injected a driver that accepts the playlist and song but refuses the return:

```sh
node --input-type=module -e '
import {createSpotify} from "./bridge/spotify.mjs";
let tick,calls=0;
const A="spotify:playlist:"+"a".repeat(22),S="spotify:track:"+"s".repeat(22);
const state={ok:true,running:true,state:"playing",uri:S,context:"",position:1,duration:200};
const s=createSpotify({
  driver:{
    state:async()=>({...state}),
    play:async u=>u===A&&++calls>1?{ok:false,status:429}:{ok:true}
  },
  timers:{setInterval:f=>(tick=f,1),clearInterval(){}}
});
await s.play(A); await s.play(S); await tick();
state.position=199; await tick();
console.log("playlist attempts",calls,"status",await s.status(),"health",s.health());
'
```

Fix class: Preserve pending transitions until confirmed successful, with bounded retry for transient failures and an observable terminal error.

assert: a refused queued transition remains pending or reports failure ; repro: command above ; evidence: `"playlist attempts 2"` followed by `"ok: true"` and `"queued: null"` in both status and health.

## Limitations

No files outside the export were read. Fifteen selected read-only regression tests passed. An additional existing test was blocked by its temporary-directory write; the full suite and bridge integration tests were not run. Reproductions used injected drivers and VM execution, without live Spotify, browser notifications, or Claude session records.
