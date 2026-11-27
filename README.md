# KEYS: The 2011 Jupiter Incident — browser vertical slice

A playable Three.js prototype of the full seven-phase campaign from the design bible: Home → Taxi → Helicopter → Pad combat and liftoff → zero-g repairs → "2 HOURS LATER.." Keys incident → escape pod and aftermath. It uses greybox-plus procedural assets, so there are no downloads beyond Three.js itself.

## Run it

```bash
npm start             # serves on http://localhost:8080 (any static server works)
npm test              # 12 headless tests for the engine-agnostic systems
npm run check         # syntax-check every module
```

Open `http://localhost:8080`, click **Start campaign**, or pick a chapter. Three.js r160 loads from jsDelivr via the import map in `index.html`; to work offline, vendor `three` locally and point the import map at it.

URL options: `?phase=SpaceRepairs` starts at a phase; `?debug` logs every event-bus message. `window.KEYS` exposes the game in the console.

## Controls

| Action | Key |
| --- | --- |
| Move / look | WASD / mouse |
| Sprint (earth) · suit boost (zero-g) | Shift |
| Jump · up (zero-g) / down (zero-g) | Space / Ctrl |
| Roll (zero-g) · brace on rail (cancels recoil push) | Q, E · hold B |
| Interact (tap) · repair (hold) | F |
| Fire · reload · flashlight | LMB · R · T |
| Camcorder (Retrieved Footage) · CAM-03 picture-in-picture | C · V |
| Toggle zero-g (debug) · complete phase objectives (debug) | G · ] |

## Layout

```
src/
  core/      EventBus, CampaignStateMachine, vec (plain-object math)
  data/      phases (objectives, timers, overlays), crew (profiles, blackbox lines, news)
  player/    FirstPersonController (Three.js), Weapon, PlayerVitals
  systems/   ShipRepairSystem, AudioEngine (procedural WebAudio)
  ai/        KeyEntityAI + KeySwarmDirector
  ui/        OverlayController (Standard3D, RetrievedFootage, Cam03ModuleB, BlackboxFeed, MemorialAftermath)
  world/     Assets (procedural face-Keys, hunters, crew, Jupiter, quilted module material)
  Game.js    phase builders/scripts for all 7 phases + system wiring
tests/       node:test suite for the engine-agnostic systems
```

Everything in `core/`, `data/`, `systems/ShipRepairSystem`, `ai/`, `player/Weapon` and `player/PlayerVitals` has **no Three.js dependency**. These are the reference implementation for the UE5 port (see bible section 9), and they are what the tests cover.

## Casting

Crew names, portraits and lines live in `src/data/crew.js` as swappable profile slots. The default cast is original; real creators' names or likenesses should only be dropped in with their written permission.

## Verified

- `npm test`: 12/12 pass (campaign order, departure timer fail/restart, every repair type, Key A/B behaviour, swarm, weapons, stress).
- A headless Chrome run with a stand-in Three.js module drove the whole campaign, from Home to the memorial and post-credits, with zero runtime errors, and every overlay mode was screenshot-checked.
- Not yet verified: real WebGL rendering, lighting levels and feel. Those need a run in a browser with the actual Three.js CDN.
