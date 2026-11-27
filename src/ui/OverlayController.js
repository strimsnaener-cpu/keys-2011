import { CREW, BLACKBOX_EVENTS, MEMORIAL_ORDER, NEWS } from '../data/crew.js';

// HUD + analog overlay state controller (bible section 7). DOM-based so it
// layers over the WebGL canvas; the UE5 port maps each mode to a UMG widget.
//
// Modes: Standard3D | RetrievedFootage | Cam03ModuleB | BlackboxFeed | MemorialAftermath
// Events: overlay:mode, blackbox:line, blackbox:killed, blackbox:done, card:done, news:done
export const OverlayMode = Object.freeze({
  Standard3D: 'Standard3D',
  RetrievedFootage: 'RetrievedFootage',
  Cam03ModuleB: 'Cam03ModuleB',
  BlackboxFeed: 'BlackboxFeed',
  MemorialAftermath: 'MemorialAftermath',
});

const CAM03_EPOCH = Date.UTC(2011, 6, 14, 23, 55, 16); // 2011-07-14 23:55:16

const el = (tag, cls, parent, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
};

const pad = (n) => String(n).padStart(2, '0');
const camStamp = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};

export class OverlayController {
  constructor(bus, root) {
    this.bus = bus;
    this.root = root;
    this.mode = OverlayMode.Standard3D;
    this.returnMode = OverlayMode.Standard3D;
    this.footageIndex = 1;
    this.camSeconds = 0;
    this.pip = false;
    this.reducedEffects = false;
    this.killed = new Set();
    this.blackboxQueue = [];
    this.blackbox = null; // { event, t, lineIndex }
    this.card = null;
    this.news = null;
    this.staticTimer = 0;
    this._build();
    this.setMode(OverlayMode.Standard3D);
  }

  _build() {
    const r = this.root;
    r.classList.add('overlay-root');

    // Post-FX layers (CSS-driven; opacity capped in the interaction zone by CSS mask).
    this.fx = el('div', 'fx', r);
    this.fxVignette = el('div', 'fx-vignette', this.fx);
    this.fxGrain = el('div', 'fx-grain', this.fx);
    this.fxScan = el('div', 'fx-scanlines', this.fx);
    this.fxStatic = el('div', 'fx-static', this.fx);
    this.fxRed = el('div', 'fx-red', this.fx);
    this.fxWhite = el('div', 'fx-white', this.fx);

    // Standard HUD.
    this.hud = el('div', 'hud', r);
    this.hudObjective = el('div', 'hud-objective', this.hud);
    this.hudTimer = el('div', 'hud-timer', this.hud);
    this.hudVitals = el('div', 'hud-vitals', this.hud);
    this.barHealth = this._bar('HP', 'health');
    this.barStamina = this._bar('STA', 'stamina');
    this.barStress = this._bar('STRESS', 'stress');
    this.hudAmmo = el('div', 'hud-ammo', this.hud);
    this.hudShip = el('div', 'hud-ship', this.hud);
    this.reticle = el('div', 'reticle', r);
    this.prompt = el('div', 'prompt', r);
    this.subtitle = el('div', 'subtitle', r);

    // Retrieved Footage camcorder frame.
    this.footage = el('div', 'frame footage', r);
    this.footageLabel = el('div', 'footage-label', this.footage);
    el('div', 'footage-rec', this.footage, '● REC');
    el('div', 'footage-batt', this.footage, '▮▮▮▯');
    this.footageDate = el('div', 'footage-date', this.footage);
    el('div', 'footage-brackets', this.footage);

    // CAM-03 Module B CCTV frame.
    this.cam = el('div', 'frame cam03', r);
    el('div', 'cam-tl', this.cam, 'CAM-03');
    this.camTime = el('div', 'cam-tr', this.cam);
    el('div', 'cam-bl', this.cam, 'MODULE B');
    el('div', 'cam-br', this.cam, 'JUPITER ORBIT');
    this.camBand = el('div', 'cam-band', this.cam);

    // Picture-in-picture CAM-03 (key V).
    this.pipBox = el('div', 'pip', r);
    el('div', 'pip-label', this.pipBox, 'CAM-03 · MODULE B');
    el('div', 'pip-scan', this.pipBox);

    // Blackbox audio feed.
    this.bb = el('div', 'frame blackbox', r);
    this.bbStatic = el('div', 'bb-static', this.bb);
    this.bbColumn = el('div', 'bb-column', this.bb);
    this.bbCorner = el('div', 'bb-corner', this.bb);
    this.portraits = {};
    for (const [id, crew] of Object.entries(CREW)) {
      if (!crew.slot) continue;
      const parent = crew.slot === 'bottom-right' ? this.bbCorner : this.bbColumn;
      const p = el('div', 'bb-portrait', parent);
      p.style.setProperty('--tint', crew.portraitColor);
      el('div', 'bb-face', p);
      el('div', 'bb-name', p, crew.short);
      el('div', 'bb-tag', p, '');
      this.portraits[id] = p;
    }
    el('div', 'bb-title', this.bb, 'BLACKBOX AUDIO FEED · RECOVERED');
    this.bbLog = el('div', 'bb-log', this.bb);

    // Full-screen title card ("2 HOURS LATER..").
    this.cardEl = el('div', 'card', r);

    // Shenanigans News desk.
    this.newsEl = el('div', 'news', r);
    const desk = el('div', 'news-desk', this.newsEl);
    el('div', 'news-anchor left', desk);
    el('div', 'news-anchor right', desk);
    el('div', 'news-logo', this.newsEl, 'SHENANIGANS NEWS');
    el('div', 'news-breaking', this.newsEl, 'BREAKING');
    const tick = el('div', 'news-ticker', this.newsEl);
    this.newsTicker = el('div', 'news-ticker-text', tick);
    this.newsVo = el('div', 'news-vo', this.newsEl);

    // Memorial.
    this.memorial = el('div', 'frame memorial', r);
    this.memTitle = el('div', 'mem-title', this.memorial, "To those who we've lost...");
    this.memSub = el('div', 'mem-sub', this.memorial, 'Никогда не забудем...');
    const row = el('div', 'mem-row', this.memorial);
    for (const id of MEMORIAL_ORDER) {
      const card = el('div', 'mem-card', row);
      el('div', 'mem-photo', card).style.setProperty('--tint', CREW[id].portraitColor);
      el('div', 'mem-name', card, CREW[id].name);
      el('div', 'mem-org', card, 'NASA · JUPITER EXPEDITION I');
    }
  }

  _bar(label, key) {
    const wrap = el('div', `bar bar-${key}`, this.hudVitals);
    el('span', 'bar-label', wrap, label);
    const track = el('div', 'bar-track', wrap);
    return el('div', 'bar-fill', track);
  }

  setMode(mode, { footageIndex } = {}) {
    if (!Object.values(OverlayMode).includes(mode)) throw new Error(`Unknown overlay mode ${mode}`);
    if (footageIndex !== undefined) this.footageIndex = footageIndex;
    this.mode = mode;
    this.root.dataset.mode = mode;
    this.footageLabel.textContent = `Retrieved Footage ${this.footageIndex}`;
    this.bus.emit('overlay:mode', { mode });
  }

  // Player toggle for the camcorder (key C). Ignored while scripted modes run.
  toggleCamcorder() {
    if (this.mode === OverlayMode.RetrievedFootage) this.setMode(this.returnMode);
    else if (this.mode === OverlayMode.Standard3D || this.mode === OverlayMode.Cam03ModuleB) {
      this.returnMode = this.mode;
      this.setMode(OverlayMode.RetrievedFootage);
    }
  }

  setPip(on) {
    this.pip = on;
    this.root.classList.toggle('pip-on', on);
  }

  // Pixel rect (CSS px, top-left origin) the renderer draws the CAM-03 view into.
  layoutPip(rect) {
    const s = this.pipBox.style;
    s.left = `${rect.x}px`;
    s.top = `${rect.y}px`;
    s.width = `${rect.w}px`;
    s.height = `${rect.h}px`;
  }

  setReducedEffects(on) {
    this.reducedEffects = on;
    this.root.classList.toggle('reduced', on);
  }

  setPrompt(text) {
    this.prompt.textContent = text ?? '';
    this.prompt.style.opacity = text ? 1 : 0;
  }

  say(text, seconds = 3) {
    this.subtitle.textContent = text;
    this.subtitle.style.opacity = 1;
    clearTimeout(this._subT);
    this._subT = setTimeout(() => (this.subtitle.style.opacity = 0), seconds * 1000);
  }

  setHud({ health, stamina, stress, weapon, objective, timer, ship }) {
    this.barHealth.style.width = `${health}%`;
    this.barStamina.style.width = `${stamina}%`;
    this.barStress.style.width = `${stress}%`;
    this.hudAmmo.textContent = weapon ? `${weapon.inMag} / ${weapon.reserve}  ${weapon.def.name}` : '';
    this.hudObjective.textContent = objective ? `▸ ${objective}` : '';
    if (timer !== undefined && timer !== null) {
      const m = Math.floor(timer / 60);
      const s = Math.floor(timer % 60);
      this.hudTimer.textContent = `LAUNCH IN ${m}:${pad(s)}`;
    } else this.hudTimer.textContent = '';
    this.hudShip.textContent = ship
      ? `P ${ship.pressure.toFixed(1)} kPa · O2 ${ship.o2.toFixed(1)}% · COOL ${ship.coolant.toFixed(0)}°C`
      : '';
  }

  // tier from PlayerVitals.STRESS_TIERS, proximity 0..1 from the swarm director.
  setStress(tier, proximity = 0) {
    const k = this.reducedEffects ? 0.25 : 1;
    const s = this.root.style;
    s.setProperty('--vignette', String(tier.vignette * k + proximity * 0.25 * k));
    s.setProperty('--chroma', String(tier.chroma * k));
    s.setProperty('--grain', String(Math.min(0.18, (0.04 + proximity * 0.14) * k)));
    this._staticEvery = tier.staticEvery;
    this._proximity = proximity;
  }

  flash(kind = 'white', ms = 140) {
    const layer = kind === 'red' ? this.fxRed : this.fxWhite;
    layer.style.opacity = this.reducedEffects ? 0.2 : 0.85;
    setTimeout(() => (layer.style.opacity = 0), ms);
  }

  whiteout(amount) {
    this.fxWhite.style.opacity = String(Math.min(0.9, amount) * (this.reducedEffects ? 0.3 : 1));
  }

  // Blackbox distress cascade.
  queueBlackbox(eventKey) {
    if (!BLACKBOX_EVENTS[eventKey]) throw new Error(`Unknown blackbox event ${eventKey}`);
    this.blackboxQueue.push(eventKey);
  }

  get blackboxBusy() {
    return !!this.blackbox || this.blackboxQueue.length > 0;
  }

  _startNextBlackbox() {
    const key = this.blackboxQueue.shift();
    const event = BLACKBOX_EVENTS[key];
    if (this.mode !== OverlayMode.BlackboxFeed) this.returnMode = this.mode;
    this.blackbox = { key, event, t: 0, lineIndex: 0, killed: false };
    this.bbLog.innerHTML = '';
    for (const p of Object.values(this.portraits)) p.classList.remove('speaking');
    this.portraits[event.crewId].classList.add('speaking');
    this.setMode(OverlayMode.BlackboxFeed);
  }

  _tickBlackbox(dt) {
    if (!this.blackbox && this.blackboxQueue.length) this._startNextBlackbox();
    const b = this.blackbox;
    if (!b) return;
    b.t += dt;
    const crew = CREW[b.event.crewId];
    while (b.lineIndex < b.event.lines.length && b.t >= b.event.lines[b.lineIndex].at) {
      const line = b.event.lines[b.lineIndex++];
      const row = el('div', 'bb-line', this.bbLog);
      el('b', '', row, `${crew.short}: `);
      row.appendChild(document.createTextNode(line.text));
      while (this.bbLog.children.length > 2) this.bbLog.removeChild(this.bbLog.firstChild);
      this.bus.emit('blackbox:line', { crewId: b.event.crewId, text: line.text });
    }
    if (!b.killed && b.t >= b.event.killedAt) {
      b.killed = true;
      this.killed.add(b.event.crewId);
      const p = this.portraits[b.event.crewId];
      p.classList.add('killed');
      p.querySelector('.bb-tag').textContent = '(killed)';
      this._flashPortrait(p);
      this.bus.emit('blackbox:killed', { crewId: b.event.crewId, key: b.key });
    }
    if (b.t >= b.event.killedAt + 1.6) {
      this.blackbox = null;
      this.portraits[b.event.crewId].classList.remove('speaking');
      if (!this.blackboxQueue.length) this.setMode(this.returnMode);
      this.bus.emit('blackbox:done', { key: b.key });
    }
  }

  _flashPortrait(p) {
    if (this.reducedEffects) return p.classList.add('red-steady');
    let n = 0;
    const tick = () => {
      p.classList.toggle('red-flash');
      if (++n < 6) setTimeout(tick, 120);
      else p.classList.add('red-flash');
    };
    tick();
  }

  showCard(text, seconds = 2.5) {
    this.card = { t: 0, seconds };
    this.cardEl.textContent = text;
    this.cardEl.classList.add('on');
  }

  showNews(kind, seconds = 9) {
    const n = NEWS[kind];
    this.news = { t: 0, seconds, kind };
    this.newsTicker.textContent = `${n.tickerText}   •   ${n.tickerText}`;
    this.newsVo.textContent = n.voiceover ?? '';
    this.newsEl.classList.add('on');
  }

  showMemorial() {
    this.setMode(OverlayMode.MemorialAftermath);
  }

  update(dt) {
    // CAM-03 clock runs from 2011-07-14 23:55:16.
    this.camSeconds += dt;
    this.camTime.textContent = camStamp(CAM03_EPOCH + this.camSeconds * 1000);
    this.footageDate.textContent = camStamp(CAM03_EPOCH - 212 * 864e5 + this.camSeconds * 1000).slice(0, 10);

    // Random static bursts per stress tier.
    if (this._staticEvery) {
      this.staticTimer -= dt;
      if (this.staticTimer <= 0) {
        this.staticTimer = this._staticEvery * (0.7 + Math.random() * 0.6);
        this.fxStatic.classList.add('burst');
        setTimeout(() => this.fxStatic.classList.remove('burst'), 180);
      }
    }
    this.fxStatic.style.opacity = String(Math.min(0.5, (this._proximity ?? 0) * 0.45) * (this.reducedEffects ? 0.25 : 1));

    this._tickBlackbox(dt);

    if (this.card) {
      this.card.t += dt;
      if (this.card.t >= this.card.seconds) {
        this.card = null;
        this.cardEl.classList.remove('on');
        this.bus.emit('card:done', {});
      }
    }
    if (this.news) {
      this.news.t += dt;
      if (this.news.t >= this.news.seconds) {
        const kind = this.news.kind;
        this.news = null;
        this.newsEl.classList.remove('on');
        this.bus.emit('news:done', { kind });
      }
    }
  }
}
