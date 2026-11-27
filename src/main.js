import { Game } from './Game.js';
import { PHASE_ORDER } from './data/phases.js';

const canvas = document.getElementById('game');
const overlayRoot = document.getElementById('overlay');
const menu = document.getElementById('menu');
const game = new Game({ canvas, overlayRoot });

// ?phase=SpaceRepairs jumps straight to a phase; ?debug logs every bus event.
const params = new URLSearchParams(location.search);
if (params.has('debug')) game.bus.debug = true;

function begin(phase) {
  game.overlay.setReducedEffects(document.getElementById('reduced').checked);
  menu.style.display = 'none';
  game.start(phase);
  canvas.requestPointerLock?.();
}

const urlPhase = params.get('phase');
const startPhase = urlPhase && PHASE_ORDER.includes(urlPhase) ? urlPhase : PHASE_ORDER[0];
const play = document.getElementById('play');
if (startPhase !== PHASE_ORDER[0]) play.textContent = `Start at ${startPhase}`;
play.addEventListener('click', () => begin(startPhase));
for (const b of document.querySelectorAll('[data-phase]')) b.addEventListener('click', () => begin(b.dataset.phase));

window.KEYS = game; // console access for tuning
