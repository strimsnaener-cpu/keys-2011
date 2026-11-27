// Headless tests for the engine-agnostic systems: `node --test tests/`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/EventBus.js';
import { CampaignStateMachine } from '../src/core/CampaignStateMachine.js';
import { Phase, PHASE_ORDER, PHASE_DEFS, DEPARTURE_TIMER_SECONDS } from '../src/data/phases.js';
import { ShipRepairSystem, FaultKind } from '../src/systems/ShipRepairSystem.js';
import { KeyEntityAI, KeySwarmDirector, KeyState } from '../src/ai/KeyEntityAI.js';
import { Weapon } from '../src/player/Weapon.js';
import { PlayerVitals } from '../src/player/PlayerVitals.js';

const record = (bus) => {
  const log = [];
  bus.on('*', (e) => log.push(e));
  return log;
};
const completeAll = (csm) => {
  for (const o of csm.def.objectives) csm.completeObjective(o.id);
};

test('campaign runs all seven phases in order', () => {
  const bus = new EventBus();
  const csm = new CampaignStateMachine(bus);
  const entered = [];
  bus.on('phase:enter', ({ phase }) => entered.push(phase));
  csm.start();
  for (let i = 0; i < PHASE_ORDER.length; i++) {
    assert.equal(csm.advance(), false, 'cannot advance with objectives open');
    completeAll(csm);
    assert.equal(csm.advance(), true);
  }
  assert.deepEqual(entered, PHASE_ORDER);
  assert.equal(csm.finished, true);
});

test('departure timer persists into the taxi, stops at the heli, and fails back to Home', () => {
  const bus = new EventBus();
  const csm = new CampaignStateMachine(bus);
  const log = record(bus);
  csm.start();
  csm.update(100);
  completeAll(csm);
  csm.advance();
  assert.equal(csm.current, Phase.TaxiAirport);
  assert.ok(Math.abs(csm.timers.get('departure') - (DEPARTURE_TIMER_SECONDS - 100)) < 1e-9);
  csm.update(DEPARTURE_TIMER_SECONDS); // expire
  assert.equal(csm.current, Phase.HomePacking, 'restarts from the phase that started the timer');
  assert.ok(log.some((e) => e.type === 'campaign:failed' && e.payload.reason === 'timer:departure'));
  completeAll(csm);
  csm.advance();
  completeAll(csm);
  csm.advance();
  assert.equal(csm.current, Phase.HeliLaunchPad);
  assert.equal(csm.timers.has('departure'), false);
});

test('every phase has objectives and a known overlay', () => {
  const modes = ['Standard3D', 'RetrievedFootage', 'Cam03ModuleB', 'BlackboxFeed', 'MemorialAftermath'];
  for (const p of PHASE_ORDER) {
    assert.ok(PHASE_DEFS[p].objectives.length > 0, p);
    assert.ok(modes.includes(PHASE_DEFS[p].overlay), p);
  }
});

test('hull breach drains pressure until sealed, then recovers', () => {
  const bus = new EventBus();
  const ship = new ShipRepairSystem(bus);
  const t = ship.addFault(FaultKind.HullBreach, 'Node1', 1);
  for (let i = 0; i < 10; i++) ship.update(1);
  assert.ok(Math.abs(ship.state.pressure - (101.3 - 8)) < 1e-6);
  // Blocked by a nearby Key: no progress.
  ship.setBlocked(t.id, true);
  assert.equal(ship.hold(t.id, 1), false);
  ship.setBlocked(t.id, false);
  for (let i = 0; i < 6; i++) ship.hold(t.id, 0.5); // 3 s sealant
  assert.equal(t.stepIndex, 1);
  for (let i = 0; i < 3; i++) ship.hold(t.id, 0.5); // 1.5 s patch
  assert.equal(t.fixed, true);
  const before = ship.state.pressure;
  ship.update(2);
  assert.ok(ship.state.pressure > before);
});

test('breaker: wrong order arcs and resets the step; right order restores power', () => {
  const bus = new EventBus();
  const log = record(bus);
  const ship = new ShipRepairSystem(bus);
  const t = ship.addFault(FaultKind.BlownBreaker, 'ModuleA', 1);
  ship.update(0.1);
  assert.equal(ship.state.modulePower.ModuleA, 0);
  for (const f of ['fuse1', 'fuse2', 'fuse3']) assert.equal(ship.press(t.id, f), true);
  assert.equal(ship.press(t.id, 'A'), true);
  assert.equal(ship.press(t.id, 'C'), false, 'C before B is wrong');
  assert.ok(log.some((e) => e.type === 'repair:arcFlash'));
  assert.equal(t.stepIndex, 1, 'fuses stay replaced');
  assert.equal(t.stepProgress, 0, 'breaker step resets');
  for (const b of ['A', 'B', 'C']) ship.press(t.id, b);
  assert.equal(t.fixed, true);
  assert.equal(ship.state.modulePower.ModuleA, 100);
});

test('O2 dial only locks inside the green band and critical fires below 16%', () => {
  const bus = new EventBus();
  const log = record(bus);
  const ship = new ShipRepairSystem(bus);
  const t = ship.addFault(FaultKind.O2Valve, 'Node1', 1);
  ship.update(40); // 21 - 6 = 15%
  assert.ok(log.some((e) => e.type === 'ship:critical' && e.payload.system === 'o2'));
  ship.setDial(t.id, 0.5);
  assert.equal(ship.confirmDial(t.id), false);
  ship.setDial(t.id, 0.7);
  assert.equal(ship.confirmDial(t.id), true);
  assert.equal(t.fixed, true);
  ship.update(20);
  assert.ok(log.some((e) => e.type === 'ship:recovered' && e.payload.system === 'o2'));
});

const ctx = (playerPos, playerForward, los = true) => ({ playerPos, playerForward, los });

test('face-Key only drifts while unseen, then presses on the visor', () => {
  const bus = new EventBus();
  const log = record(bus);
  const key = new KeyEntityAI(bus, { form: 'A', position: { x: 0, y: 0, z: -10 } });
  const player = { x: 0, y: 0, z: 0 };
  const lookingAt = { x: 0, y: 0, z: -1 };
  const lookingAway = { x: 0, y: 0, z: 1 };
  key.update(0.1, ctx(player, lookingAt));
  assert.equal(key.state, KeyState.Drift);
  const z0 = key.position.z;
  for (let i = 0; i < 20; i++) key.update(0.1, ctx(player, lookingAt));
  assert.equal(key.position.z, z0, 'frozen while watched');
  assert.equal(key.eyesOpen, false, 'eyes closed while watched');
  for (let i = 0; i < 300 && key.state !== KeyState.PressAttack; i++) key.update(0.1, ctx(player, lookingAway));
  assert.equal(key.state, KeyState.PressAttack);
  key.update(0.5, ctx(player, lookingAway));
  const tick = log.find((e) => e.type === 'key:pressTick');
  assert.ok(tick && tick.payload.stress > 0 && tick.payload.damage > 0);
});

test('face-Key staggers on a carbine hit and dies in 3 hits', () => {
  const bus = new EventBus();
  const key = new KeyEntityAI(bus, { form: 'A', position: { x: 0, y: 0, z: -5 } });
  key.update(0.1, ctx({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }));
  key.takeDamage(28);
  assert.equal(key.state, KeyState.Stagger);
  key.takeDamage(28);
  assert.equal(key.alive, true);
  key.takeDamage(28);
  assert.equal(key.state, KeyState.Dead);
});

test('hunter charges, fires a dodgeable beam, and a head shot cancels the charge', () => {
  const bus = new EventBus();
  const log = record(bus);
  const h = new KeyEntityAI(bus, { form: 'B', position: { x: 0, y: 0, z: -10 } });
  const p = { x: 0, y: 0, z: 0 };
  const f = { x: 0, y: 0, z: -1 };
  h.update(0.05, ctx(p, f));
  assert.equal(h.state, KeyState.Stalk);
  h.update(0.05, ctx(p, f));
  assert.equal(h.state, KeyState.BeamCharge);
  for (let i = 0; i < 18; i++) h.update(0.05, ctx(p, f));
  assert.equal(h.state, KeyState.Beam);
  h.update(0.05, ctx(p, f));
  assert.ok(log.some((e) => e.type === 'key:beamTick'), 'player in the cone takes damage');
  const ticks = log.filter((e) => e.type === 'key:beamTick').length;
  h.update(0.05, ctx({ x: 6, y: 0, z: 0 }, f)); // sidestep out of the 6° cone
  assert.equal(log.filter((e) => e.type === 'key:beamTick').length, ticks, 'dodged');

  const h2 = new KeyEntityAI(bus, { form: 'B', position: { x: 0, y: 0, z: -10 } });
  h2.update(0.05, ctx(p, f));
  h2.update(0.05, ctx(p, f));
  assert.equal(h2.state, KeyState.BeamCharge);
  h2.takeDamage(28, { head: true });
  assert.equal(h2.state, KeyState.Stagger);
  assert.ok(h2.cooldowns.beam > 0);
  h2.takeDamage(28);
  assert.ok(h2.limp > 0, 'limb hit limps');
});

test('swarm director reports proximity and counts kills', () => {
  const bus = new EventBus();
  const swarm = new KeySwarmDirector(bus);
  swarm.spawnWave('A', 4, { x: 0, y: 0, z: -6 }, 2);
  const r = swarm.update(0.1, ctx({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }));
  assert.ok(r.maxProximity > 0.4 && r.maxProximity < 1);
  for (const k of swarm.alive) k.takeDamage(999);
  assert.equal(swarm.kills, 4);
  assert.equal(swarm.alive.length, 0);
  for (let i = 0; i < 10; i++) swarm.update(1, ctx({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }));
  assert.equal(swarm.keys.length, 0, 'corpses despawn after 8 s');
});

test('weapon: fire rate, dry fire, reload', () => {
  const bus = new EventBus();
  const w = new Weapon(bus, 'pistol', () => 0.5);
  assert.ok(w.fire(0));
  assert.equal(w.fire(0.1), null, '4 rps = 0.25 s between shots');
  let t = 0.25;
  while (w.inMag > 0) {
    assert.ok(w.fire(t));
    t += 0.25;
  }
  assert.equal(w.fire(t + 1), null);
  assert.equal(w.reload(t + 1), true);
  assert.equal(w.inMag, 12);
  assert.equal(w.reserve, 24);
  assert.equal(w.fire(t + 1.5), null, 'still reloading');
  assert.ok(w.fire(t + 3));
});

test('stress rises near Keys, tiers up, and decays when safe', () => {
  const bus = new EventBus();
  const v = new PlayerVitals(bus);
  for (let i = 0; i < 40; i++) v.update(0.1, { maxKeyProximity: 0.85, eyeContact: true, dark: false, keysNear: true, powered: true });
  assert.ok(v.stress > 85, `stress ${v.stress}`);
  assert.equal(v.tier.hallucinate, true);
  for (let i = 0; i < 200; i++) v.update(0.1, { maxKeyProximity: 0, eyeContact: false, dark: false, keysNear: false, powered: true });
  assert.equal(v.stress, 0);
  v.damage(100);
  assert.equal(v.dead, true);
});
