// Campaign phase definitions: objectives, default overlay, gravity, timers.
// Scene ids match section 4 of the design bible.
export const Phase = Object.freeze({
  HomePacking: 'HomePacking',
  TaxiAirport: 'TaxiAirport',
  HeliLaunchPad: 'HeliLaunchPad',
  CombatLiftoff: 'CombatLiftoff',
  SpaceRepairs: 'SpaceRepairs',
  KeysIncidentCombat: 'KeysIncidentCombat',
  EscapeAftermath: 'EscapeAftermath',
});

export const PHASE_ORDER = [
  Phase.HomePacking,
  Phase.TaxiAirport,
  Phase.HeliLaunchPad,
  Phase.CombatLiftoff,
  Phase.SpaceRepairs,
  Phase.KeysIncidentCombat,
  Phase.EscapeAftermath,
];

// Prototype timings are compressed (full game values are in the bible).
export const DEPARTURE_TIMER_SECONDS = 420;

export const PHASE_DEFS = {
  [Phase.HomePacking]: {
    title: 'Home — The Launch Call',
    gravity: 'earth',
    overlay: 'Standard3D',
    startTimers: { departure: DEPARTURE_TIMER_SECONDS },
    objectives: [
      { id: 'answer_call', label: 'Answer the phone' },
      { id: 'pack_camcorder', label: 'Pack the camcorder' },
      { id: 'pack_comms', label: 'Pack the comms headset' },
      { id: 'pack_snacks', label: 'Pack the snack bag' },
      { id: 'pack_charger', label: 'Pack the charger' },
      { id: 'pack_beanie', label: 'Pack the lucky beanie' },
      { id: 'leave_home', label: 'Grab your keys and leave' },
    ],
  },
  [Phase.TaxiAirport]: {
    title: 'Taxi to the Airport',
    gravity: 'seated',
    overlay: 'Standard3D',
    objectives: [{ id: 'arrive_airport', label: 'Ride to the staging airport' }],
  },
  [Phase.HeliLaunchPad]: {
    title: 'Squad Meetup & Helicopter',
    gravity: 'earth',
    overlay: 'Standard3D',
    stopTimers: ['departure'],
    objectives: [
      { id: 'greet_algo', label: 'Greet Mateo' },
      { id: 'greet_dash', label: 'Greet Dash' },
      { id: 'greet_felix', label: 'Greet Felix' },
      { id: 'greet_nico', label: 'Greet Nico' },
      { id: 'board_heli', label: 'Board the helicopter' },
      { id: 'land_pad', label: 'Fly to the launch pad' },
    ],
  },
  [Phase.CombatLiftoff]: {
    title: 'Pad Incident & Liftoff',
    gravity: 'earth',
    overlay: 'Standard3D',
    objectives: [
      { id: 'clear_drones', label: 'Destroy the rogue drones' },
      { id: 'switch_1', label: 'Arm guarded switch 1' },
      { id: 'switch_2', label: 'Arm guarded switch 2' },
      { id: 'switch_3', label: 'Arm guarded switch 3' },
      { id: 'ignition', label: 'Press IGNITION' },
      { id: 'reach_orbit', label: 'Survive ascent' },
    ],
  },
  [Phase.SpaceRepairs]: {
    title: 'Deep Space Transit',
    gravity: 'zero',
    overlay: 'Standard3D',
    objectives: [
      { id: 'fix_breach', label: 'Seal the hull breach' },
      { id: 'fix_breaker', label: 'Replace fuses and reset breakers' },
      { id: 'fix_o2', label: 'Set the O2 valve' },
      { id: 'day212_log', label: 'Record the Day 212 log' },
      { id: 'sleep', label: 'Rest in your bunk' },
    ],
  },
  [Phase.KeysIncidentCombat]: {
    title: '2 HOURS LATER..',
    gravity: 'zero',
    overlay: 'Standard3D', // switches to Cam03ModuleB on entering Module B (scene 6.2)
    objectives: [
      { id: 'reach_module_b', label: 'Get to Module B' },
      { id: 'get_gun', label: 'Break open the weapon locker' },
      { id: 'survive_waves', label: 'Survive the Keys' },
      { id: 'reach_pod', label: 'Reach the escape pod' },
    ],
  },
  [Phase.EscapeAftermath]: {
    title: 'Aftermath',
    gravity: 'earth',
    overlay: 'Standard3D',
    objectives: [
      { id: 'launch_pod', label: 'Pull the pod launch handle' },
      { id: 'aftermath_done', label: '...' },
    ],
  },
};
