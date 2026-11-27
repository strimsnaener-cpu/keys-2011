// Crew profiles are data-driven slots: swap names, portraits and voices for
// licensed likenesses without touching game logic (see bible section 1).
export const CREW = {
  crew_protagonist: {
    name: 'Wade "Tank" Hollister',
    short: 'TANK',
    portraitColor: '#c9a46a',
    slot: null,
  },
  crew_algo: {
    name: 'Mateo O. Algo',
    short: 'MATEO',
    portraitColor: '#8a7f6b',
    slot: 'left-0',
  },
  crew_dash: {
    name: 'Desmond "Dash" Okafor',
    short: 'DASH',
    portraitColor: '#6b7f8a',
    slot: 'left-1',
  },
  crew_felix: {
    name: 'Felix Wendt',
    short: 'FELIX',
    portraitColor: '#7f8a6b',
    slot: 'left-2',
  },
  crew_nico: {
    name: 'Nico Brambilla',
    short: 'NICO',
    portraitColor: '#8a6b7f',
    slot: 'bottom-right',
  },
};

export const MEMORIAL_ORDER = ['crew_algo', 'crew_dash', 'crew_felix', 'crew_nico'];

// Blackbox distress cascade, in order. `at` is seconds after the trigger.
export const BLACKBOX_EVENTS = {
  algo: {
    crewId: 'crew_algo',
    lines: [
      { at: 0.0, text: 'Help, the keys are chasing me.' },
      { at: 1.6, text: 'Keys, keys, keys.' },
      { at: 3.2, text: 'O algo...' },
    ],
    killedAt: 4.4,
  },
  dash: {
    crewId: 'crew_dash',
    lines: [
      { at: 0.0, text: '[panicked breathing]' },
      { at: 1.4, text: 'Nooo' },
      { at: 2.4, text: '[screaming]' },
    ],
    killedAt: 3.4,
  },
  felix: {
    crewId: 'crew_felix',
    lines: [
      { at: 0.0, text: 'Wait, wait, wait, wait...' },
      { at: 1.5, text: 'Oh my God. No...' },
      { at: 2.8, text: 'What the fuck was that?' },
      { at: 4.0, text: '[screaming]' },
    ],
    killedAt: 4.8,
  },
  nico: {
    crewId: 'crew_nico',
    lines: [
      { at: 0.0, text: 'Hello?' },
      { at: 1.8, text: '[screaming]' },
      { at: 3.2, text: 'I see black... [audio cut]' },
    ],
    killedAt: 4.2,
  },
};

export const NEWS = {
  pre: {
    tickerText:
      'First expedition to Jupiter launch; 3 years of planning says Dr. Rennick, Engineer at NASA | Weather reports in Shenanigansville indicate heavy rain...',
  },
  post: {
    tickerText:
      "Jupiter Expedition Disaster; 4 Confirmed deceased. Wade Hollister sole survivor | Early speculations point to Hollister's weight exceeding space limits causing breach | Officials deny this claim...",
    voiceover:
      'Tonight we mourn the four astronauts of the first Jupiter expedition. One man came home.',
  },
};

export const STATUS_LOGS = {
  day212: ['Day 212 of the journey to Jupiter.', 'This is science. Alright, alright, Tank signing off.'],
  gun: 'IVE GOT A GUN!!',
};
