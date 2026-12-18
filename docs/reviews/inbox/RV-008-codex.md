EXPORT 02ff7f65551bd3bcfe9d71af196589bc

### F1 · impact: medium · confidence: high · correctness

Location: [bridge/spotify.mjs:175](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-iudYIR/bridge/spotify.mjs:175), lines 175–199 and 216–230.

Failure: Start a two-second duck, then request a 120-second voice duck at 1.9 seconds. If its volume request takes one second, the old timeout starts releasing during that request. Volume returns to 80 during the voice call. The remaining voice timeout subsequently sets volume to **zero**, with `ducked:false`.

Evidence: `release()` runs outside the serial chain. The overlapping duck leaves the old timeout armed across `await setVolume()`. Its release callbacks then run after the newer duck and clear its state; the remaining timeout later releases using `base:null`.

Validation: Executed this non-mutating reproduction using the repository’s fake clock:

```sh
node --input-type=module -e '
import fs from "node:fs"; import vm from "node:vm";
import {createSpotify} from "./bridge/spotify.mjs";
const text=fs.readFileSync("tests/unit/spotify.test.mjs","utf8");
const clock=vm.runInNewContext(text.slice(text.indexOf("function fakeClock"),text.indexOf("\ntest("))+";fakeClock()");
let volume=80,finish;
const driver={
  name:"fake",
  state:async()=>({ok:true,running:true,state:"playing",volume}),
  volume:async(v)=>{if(v===12)await new Promise(r=>finish=r);volume=v;return{ok:true}}
};
const s=createSpotify({driver,timers:clock.timers,now:clock.now});
await s.duck({hold:2}); await clock.advance(1900);
const voice=s.duck({hold:120,depth:0.15,exact:true});
for(let i=0;i<20;i++)await Promise.resolve();
await clock.advance(1000); finish(); await voice;
await clock.advance(1800);
console.log("during 120-second voice:",volume,s.health().ducked);
await clock.advance(120000);
console.log("after voice:",volume,s.health().ducked);
'
```

Fix class: Serialize timeout transitions with duck mutations, invalidate stale release generations before awaiting I/O, and prevent a release without an active base.

assert: an older release cannot alter a newer duck or release a cleared base ; repro: command above ; evidence: `"during 120-second voice: 80 false"` and `"after voice: 0 false"`

### F2 · impact: medium · confidence: high · reliability

Location: [bridge/spotify.mjs:234](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-iudYIR/bridge/spotify.mjs:234), lines 234–239 and 273–276.

Failure: Duck from 80 to 32, then press Stop while Spotify temporarily refuses the restoration. Pause reports success, but restoration has no remaining timer. Once Spotify responds again, volume remains at 32 indefinitely unless another action restores it.

Evidence: `restore()` cancels both timers before calling `settle()`. A failed settlement preserves the base but schedules no retry. `pause()` discards that failure and returns the pause result. The five-second retry exists only in the release callback.

Validation: Executed:

```sh
node --input-type=module -e '
import {createSpotify} from "./bridge/spotify.mjs";
let volume=80,refuse=false,id=0;
const jobs=new Map();
const timers={
  setTimeout(f){jobs.set(++id,f);return id},
  clearTimeout(id){jobs.delete(id)},
  setInterval(f){jobs.set(++id,f);return id},
  clearInterval(id){jobs.delete(id)}
};
const driver={
  name:"fake",
  state:async()=>({ok:true,running:true,state:"playing",volume}),
  volume:async(v)=>v===80&&refuse?{ok:false,status:429}:((volume=v),{ok:true}),
  pause:async()=>({ok:true})
};
const s=createSpotify({driver,timers,now:()=>0});
await s.duck(); refuse=true;
console.log("pause:",await s.pause());
refuse=false;
console.log(JSON.stringify({volume,ducked:s.health().ducked,pendingJobs:jobs.size}));
'
```

Fix class: Maintain a restoration retry after failure from every restoration entry point, and propagate restoration failure through pause and switching.

assert: failed restoration remains scheduled while the bridge lives ; repro: command above ; evidence: `"pause: { ok: true }"` and `{"volume":32,"ducked":true,"pendingJobs":0}`

### F3 · impact: medium · confidence: high · correctness

Location: [web/index.html:661](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-iudYIR/web/index.html:661), consumer at lines 924–928; `web/engines/synth.js:170`; `web/engines/common.js:373`.

Failure: In Spotify mode, a working project using Deep field, Night watch or Far shore still plays the synthesized style layers alongside Spotify. The expected band suppression does not cover these paths.

Evidence: `E()` suppresses `layer`, but the conductor’s `layer()` calls `S.engine.layer()` directly. The Spotify wrapper forwards that call to Synth, whose space kits trigger instruments. If the engine declines a layer, some fallback paths also use unsuppressed `E('voice', ...)`.

Validation: Executed the actual wrapper and conductor dispatch in a Node VM with a spy Synth. With `SPOT.on=true`, `layer("ostinato",[60],0,1,0.3)` reached Synth. Browser reproduction: `http://127.0.0.1:4747/` → select Spotify → assign Deep field to a working project → select its Lead → Play → keep the session working until its layers enter.

Fix class: Apply band suppression before both direct layer dispatch and its fallbacks.

assert: Spotify mode never dispatches a synthesized band layer ; repro: URL and steps above ; evidence: `Spotify style dispatch: [["layer","ostinato",[60],0,1,0.3]]`

### F4 · impact: medium · confidence: high · correctness

Location: [web/engines/spotify.js:22](/var/folders/hb/c4fxl8jj0tv036nc32wzhr_h0000gn/T/review-export-iudYIR/web/engines/spotify.js:22); consumer `web/index.html:1081`.

Failure: Spotify mode with Blue hour or Afterhours throws during drum scheduling when a session is busy and Drums is enabled. Suppression should make these drum operations harmless; instead, the exception aborts that tick before lane processing.

Evidence: The wrapper converts every Synth property into a function, including the `drumKinds` array. `drumKind()` subsequently calls `.includes()` on that function. Argument evaluation occurs before `E()` can suppress the drum.

Validation: Executed the actual Synth and Spotify factories plus conductor drum functions in a Node VM. Browser reproduction: `http://127.0.0.1:4747/` → select Spotify → enable Drums → assign Blue hour to a working project → select its Lead → Play → inspect the console.

Fix class: Wrap callable methods only; preserve engine metadata and its types.

assert: wrapping an engine preserves its non-callable interface properties ; repro: URL and steps above ; evidence: `"TypeError: S.engine.drumKinds.includes is not a function"`; Synth’s property remained an array, Spotify’s did not.

### Limitations

Read the exported implementation, callers and tests; no files outside the export were read. Fourteen selected tests passed, including RV-007 F2, F4 and F5; forged-state and offline sign-in checks also passed.

Full filesystem-writing tests and bridge integration tests were not completed under the read-only constraint; a temporary-directory test encountered `EPERM`. No live Spotify account, Connect device, AppleScript playback or browser audio was exercised. Git history, ignored files, media and the prior review trail were unavailable.
