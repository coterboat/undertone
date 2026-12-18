EXPORT aaee88f468df6ee160edfaa9e85e163b

### F1 · impact: medium · confidence: high · reliability

Location: `bridge/spotify.mjs:196–214, 227–236`.

Failure: Duck volume from 80 to 32, then let the restoration request fail with HTTP 429. Volume remains 32, but the bridge clears its duck state and deletes the recovery note. The next bridge reports nothing to recover.

Evidence: `restore()` deletes the note before attempting restoration and ignores the returned failure. Automatic release and crash recovery also remove the note without confirming restoration.

Validation: Executed this reproduction with filesystem operations replaced in memory:

```sh
node --input-type=module -e '
import fs from "node:fs"; import {createSpotify} from "./bridge/spotify.mjs";
let journal, volume=80;
fs.writeFileSync=(_,s)=>{journal=s}; fs.rmSync=()=>{journal=undefined};
fs.readFileSync=()=>{if(!journal)throw Error("ENOENT");return journal};
const driver={name:"connect",state:async()=>({ok:true,running:true,state:"playing",volume}),volume:async v=>{if(v===80)return {ok:false,status:429};volume=v;return {ok:true}}};
const opts={driver,stateFile:"virtual",now:()=>0,timers:{setTimeout:()=>1,clearTimeout(){},clearInterval(){}}};
const s=createSpotify(opts); await s.duck(); await s.restore();
console.log(JSON.stringify({volume,journalPresent:!!journal,ducked:s.health().ducked,recovery:await createSpotify(opts).recover()}));'
```

Fix class: Retain the original volume and recovery note until restoration succeeds; propagate failures and preserve retryability across release, restore and recovery.

assert: failed restoration must remain recoverable ; repro: command above ; evidence: `"volume":32,"journalPresent":false,"ducked":false,"recovery":{"ok":true,"recovered":false}`

### F2 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:170–178`.

Failure: Two duck requests overlap while their status requests are pending. The first reads volume 80 and lowers it to 32. The second reads 32 and overwrites the saved original volume. Restoration then leaves volume at 32 permanently.

Evidence: Both requests pass `duck.base == null` before awaiting `status()`. Neither rechecks ownership after the await. Calls from multiple listening pages can overlap this way.

Validation:

```sh
node --input-type=module -e '
import {createSpotify} from "./bridge/spotify.mjs";
let volume=80; const pending=[];
const driver={name:"fake",state:()=>new Promise(r=>pending.push(r)),volume:async v=>(volume=v,{ok:true})};
const s=createSpotify({driver,timers:{setTimeout:()=>1,clearTimeout(){},clearInterval(){}}});
const a=s.duck(),b=s.duck();
pending[0]({ok:true,running:true,state:"playing",volume});await a;
pending[1]({ok:true,running:true,state:"playing",volume});await b;
await s.restore();console.log(JSON.stringify({original:80,restored:volume,ducked:s.health().ducked}));'
```

Fix class: Serialize duck lifecycle operations, including initialization and restoration, so overlapping requests share one original volume and stale operations cannot revive a completed duck.

assert: overlapping ducks preserve the original volume ; repro: command above ; evidence: `{"original":80,"restored":32,"ducked":false}`

### F3 · impact: medium · confidence: high · reliability

Location: `bridge/spotify-connect.mjs:60–61, 80–88`; `bridge/server.mjs:690, 695–709`.

Failure: A network exception during OAuth token exchange or token refresh escapes the Spotify error handling. The HTTP handlers attach only success callbacks, so the rejection terminates Node under its default behavior, taking down the entire bridge.

Evidence: Token fetching has no catch. Refresh happens outside `api()`’s network-error catch. The reproduction below uses the same success-only promise handling as the callback route and exited with status 1.

Validation:

```sh
node --input-type=module -e '
import {createConnect} from "./bridge/spotify-connect.mjs";
const c=createConnect({fetch:async()=>{throw Error("offline")}});
const {url}=c.login({clientId:"a".repeat(32),redirectUri:"http://127.0.0.1:4747/spotify/callback"});
c.callback({code:"good",state:new URL(url).searchParams.get("state")}).then(console.log);'
```

Fix class: Convert token transport exceptions into explicit failure results and handle rejected promises at HTTP and timer boundaries.

assert: Spotify network failures must not terminate the bridge ; repro: command above ; evidence: exit status `1`, `Error: offline`, stack through `token` at `spotify-connect.mjs:61`

### F4 · impact: medium · confidence: high · correctness

Location: `bridge/spotify.mjs:141–151`; `bridge/spotify-connect.mjs:132`.

Failure: A queued playlist change can miss the song end indefinitely. Connect polls every two seconds, but handoff requires observing the last 1.5 seconds. With 200-second tracks and polls at positions 196, 198, then 0, each boundary passes without starting the requested playlist.

Evidence: `checkEnd()` examines only the current position. It does not recognize that the track identity changed or playback position wrapped.

Validation:

```sh
node --input-type=module -e '
import {createSpotify} from "./bridge/spotify.mjs";
let tick,t=0; const plays=[];
const driver={name:"connect",pollMs:2000,state:async()=>({ok:true,running:true,state:"playing",uri:"track"+Math.floor(t/200000),position:t%200000/1000,duration:200}),play:async u=>(plays.push(u),{ok:true})};
const s=createSpotify({driver,timers:{setInterval:f=>(tick=f,1),clearInterval(){}}});
await s.play("spotify:playlist:37i9dQZF1DX0SM0LYsmbMT",{at:"end"});
for(t=2000;t<=600000;t+=2000)await tick();
console.log(JSON.stringify({elapsedSeconds:600,plays,queued:s.health().queued}));'
```

Fix class: Detect a crossed boundary using successive track identities and positions, rather than requiring a poll inside a short terminal window.

assert: a queued playlist must land when the current song ends ; repro: command above ; evidence: `{"elapsedSeconds":600,"plays":[],"queued":"spotify:playlist:37i9dQZF1DX0SM0LYsmbMT"}`

### F5 · impact: medium · confidence: high · correctness

Location: `web/index.html:708–725, 1199–1207`; `web/engines/supercollider.js:61`.

Failure: Start a voice duck while SuperCollider plays, then change mood before the voice interval expires. SuperCollider immediately receives its full level again, potentially masking the spoken answer.

Evidence: `applyLevel()` includes `voiceGain()`, but `applyMoodLevel()` writes an unattenuated engine level. Mood changes call the latter. SuperCollider plays outside the browser master gain, so browser attenuation does not compensate.

Validation: Executed the actual page functions with mocked audio outputs:

```sh
node --input-type=module -e '
import fs from "node:fs";import vm from "node:vm";
const h=fs.readFileSync("web/index.html","utf8"),levels=[];
const S={playing:true,volume:0,voiceUntil:0,audio:{master:{gain:{value:1,rampTo(){}}}}};
const c=vm.createContext({S,SPOT:{on:false},mood:()=>({trim:0}),wall:()=>0,E:(k,v)=>levels.push(v),Tone:{getDestination:()=>({volume:{rampTo(){}}})},setTimeout:()=>1,clearTimeout(){},spot(){}});
vm.runInContext(h.slice(h.indexOf("const levelDb ="),h.indexOf("function setEngine(id)")),c);
vm.runInContext("voiceDuck(60);applyMoodLevel(2)",c);
console.log(JSON.stringify({voiceUntil:S.voiceUntil,wall:0,levels}));'
```

Fix class: Centralize effective engine gain so every level update incorporates the active voice attenuation.

assert: mood changes preserve voice attenuation until expiry ; repro: command above ; evidence: `{"voiceUntil":60,"wall":0,"levels":[0.25,1]}`

## Limitations

Inspected the HEAD export and supplied diff; no Git history, ignored files, media or actual coter-kit live files were available. No files outside the export were read.

Eleven selected existing tests passed. Full `npm test` and `claude plugin test` were not rerun within the non-mutating scope. Reproductions used mocked drivers, timers or audio outputs; real Spotify devices, OAuth service, AppleScript and SuperCollider audio were not exercised.
