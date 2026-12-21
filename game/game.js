'use strict';
/* NIGHT RESCUE ROTOR
   A helicopter search-and-rescue flight game over a rain-swept coastal city.
   Real rotorcraft handling: collective + cyclic + pedals, hover drift, gusting
   wind, ground effect over roofs and water, vortex ring state (settling with
   power) when you descend fast at low forward speed, and torque/yaw coupling
   that grows with collective. Winch 6 survivors up through the storm and
   deliver each one to the hospital helipad before the fuel runs out.
   Canvas 2D, no libraries, no network. Runs offline from static files. */

const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
const W = 1280, H = 720;

// ---------- deterministic random (same city every flight) ----------
let seed = 20261221;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
function rr(a, b) { return a + rnd() * (b - a); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function dist2d(ax, az, bx, bz) { const dx = ax - bx, dz = az - bz; return Math.sqrt(dx * dx + dz * dz); }
function angNorm(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function headingDeg() { let d = Math.round((180 - heli.heading * 180 / Math.PI) % 360); if (d < 0) d += 360; return d; }

// ---------- world layout ----------
// x = east, z = north, y = altitude in metres. Sea to the east (x > 330).
const SHORE_X = 330;
const HOSPITAL = { x: -620, z: -520, roof: 44, name: 'ST. MARA HOSPITAL' };

const SITES = [
  { x: -250, z: -170, y: 30, kind: 'roof',  name: 'Flooded rooftop, Lantern St',  who: 'a grandmother and her cat' },
  { x:  640, z: -300, y: 4,  kind: 'boat',  name: 'Fishing boat Kestrel',         who: 'a deckhand with a broken wrist' },
  { x:  90,  z:  190, y: 56, kind: 'roof',  name: 'Harbourview Tower roof',       who: 'a night guard, ankle trapped' },
  { x:  580, z:   90, y: 16, kind: 'ship',  name: 'Cargo ship Alba, foredeck',    who: 'an engineer, smoke below decks' },
  { x:  470, z:  400, y: 30, kind: 'bridge',name: 'Causeway bridge pylon',        who: 'a driver whose car stalled' },
  { x:  850, z:  560, y: 22, kind: 'light', name: 'Gull Rock lighthouse',         who: 'the keeper, generator flooded' },
];

// city blocks: seeded towers west of the shore, streets every 110 m
const buildings = [];
(function buildCity() {
  for (let gx = -880; gx < 300; gx += 74) {
    for (let gz = -820; gz < 820; gz += 74) {
      if (rnd() < 0.16) continue;                       // parks / flooded lots
      const x = gx + rr(-9, 9), z = gz + rr(-9, 9);
      if (dist2d(x, z, HOSPITAL.x, HOSPITAL.z) < 150) continue;
      let nearSite = false;
      for (const s of SITES) if (s.kind === 'roof' && dist2d(x, z, s.x, s.z) < 85) nearSite = true;
      if (nearSite) continue;
      const downtown = Math.max(0, 1 - dist2d(x, z, -180, 60) / 780);
      const h = 14 + rnd() * 26 + downtown * downtown * 95 * rnd();
      const w = rr(34, 56), d = rr(34, 56);
      const tone = rr(0, 1);
      const wins = [];
      const cols = Math.max(3, Math.floor(w / 8)), rows = Math.max(3, Math.floor(h / 7));
      for (let i = 0; i < cols * rows; i++) wins.push(rnd());
      buildings.push({ x, z, w, d, h, tone, cols, rows, wins, roofKit: rnd() });
    }
  }
  // the two rescue rooftops and the hospital block are hand-placed
  buildings.push({ x: -250, z: -170, w: 58, d: 58, h: 30, tone: 0.35, cols: 7, rows: 4, wins: Array.from({length: 28}, rnd), roofKit: 0.2, site: 0 });
  buildings.push({ x: 90, z: 190, w: 52, d: 52, h: 56, tone: 0.7, cols: 6, rows: 8, wins: Array.from({length: 48}, rnd), roofKit: 0.8, site: 2 });
  buildings.push({ x: HOSPITAL.x, z: HOSPITAL.z, w: 120, d: 96, h: HOSPITAL.roof, tone: 0.5, cols: 14, rows: 6, wins: Array.from({length: 84}, rnd), roofKit: 0.5, hospital: true });
})();

// street lights + harbour lamps (glowing dots that sell the scale)
const lamps = [];
for (let x = -880; x < 330; x += 55) for (let z = -825; z < 825; z += 110) lamps.push({ x: x + rr(-3, 3), z });
for (let z = -800; z < 820; z += 64) lamps.push({ x: 318, z, quay: true });

// moored boats in the harbour + a few moving under way
const boats = [];
for (let i = 0; i < 26; i++) boats.push({ x: rr(400, 980), z: rr(-760, 760), a: rr(0, 6.28), s: rr(0.6, 1.5), hue: rnd(), bob: rr(0, 6.28) });

// ---------- helicopter state ----------
const heli = {
  x: HOSPITAL.x, z: HOSPITAL.z, y: HOSPITAL.roof + 46,
  vx: 0, vz: 0, vy: 0,
  heading: 2.33,            // radians, 0 = north(-z view fwd), grows clockwise from above
  pitch: 0, roll: 0,        // visual + thrust tilt (rad)
  collective: 0.52,         // 0..1, hover ≈ 0.52 out of ground effect
  fuel: 100,
  onGround: false,
};
const HOVER_COLL = 0.52;

const game = {
  mode: 'title',            // title | fly | done | crashed
  t: 0, timeLeft: 0, elapsed: 0,
  siteIdx: 0, rescued: 0, aboard: false,
  winch: { state: 'idle', prog: 0, len: 0 },   // idle|lower|raise|paused
  score: 0, landings: [], messages: [],
  camera: 'chase',          // chase | cockpit
  spotlight: true,
  vrs: 0,                   // 0..1 vortex ring severity
  gust: 0, windDir: 2.4, windSpd: 6,
  shake: 0, flash: 0,
  shot: 0,
};

function say(text, col) {
  game.messages.unshift({ text, col: col || '#cfe8ff', at: game.t });
  if (game.messages.length > 4) game.messages.pop();
}
function activeSite() { return game.siteIdx < SITES.length ? SITES[game.siteIdx] : null; }

// height of the surface under a point (roof, deck, water, street)
function surfaceAt(x, z) {
  let s = x > SHORE_X ? 0 : 0;
  for (const b of buildings) {
    if (Math.abs(x - b.x) < b.w / 2 && Math.abs(z - b.z) < b.d / 2) s = Math.max(s, b.h);
  }
  const site = activeSite();
  if (site && dist2d(x, z, site.x, site.z) < 26) s = Math.max(s, site.y);
  return s;
}
function overPad(x, z) { return dist2d(x, z, HOSPITAL.x, HOSPITAL.z) < 34; }

// ---------- input ----------
const keys = {};
let mouseX = 0, mouseY = 0, mouseSeen = false;
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Enter' && game.mode === 'title') startFlight();
  if (e.code === 'KeyC' && game.mode === 'fly') { game.camera = game.camera === 'chase' ? 'cockpit' : 'chase'; say('Camera: ' + game.camera.toUpperCase()); }
  if (e.code === 'KeyL') game.spotlight = !game.spotlight;
  if (e.code === 'KeyM') toggleAudio();
  if (e.code === 'KeyR' && (game.mode === 'done' || game.mode === 'crashed')) resetFlight();
});
addEventListener('keyup', e => { keys[e.code] = false; });
cv.addEventListener('mousemove', e => {
  const r = cv.getBoundingClientRect();
  mouseX = ((e.clientX - r.left) / r.width - 0.5) * 2;
  mouseY = ((e.clientY - r.top) / r.height - 0.5) * 2;
  mouseSeen = true;
});
cv.addEventListener('wheel', e => {
  e.preventDefault();
  heli.collective = clamp(heli.collective - Math.sign(e.deltaY) * 0.03, 0, 1);
}, { passive: false });
cv.addEventListener('click', () => {
  initAudio();
  if (game.mode === 'title') startFlight();
});

function resetFlight() {
  heli.x = HOSPITAL.x; heli.z = HOSPITAL.z; heli.y = HOSPITAL.roof + 46;
  heli.vx = heli.vz = heli.vy = 0; heli.heading = 2.33;
  heli.pitch = heli.roll = 0; heli.collective = HOVER_COLL; heli.fuel = 100;
  game.siteIdx = 0; game.rescued = 0; game.aboard = false;
  game.winch = { state: 'idle', prog: 0, len: 0 };
  game.score = 0; game.elapsed = 0; game.landings = []; game.messages = [];
  game.vrs = 0; game.mode = 'fly';
  say('RESCUE 1 airborne. First call: ' + SITES[0].name, '#ffd98a');
}
function startFlight() { initAudio(); resetFlight(); }

// ---------- rotorcraft physics ----------
function stepPhysics(dt) {
  game.elapsed += dt;
  // --- controls: cyclic (pitch/roll), pedals (yaw), collective ---
  let cycP = 0, cycR = 0;
  if (keys.KeyW || keys.ArrowUp) cycP += 1;
  if (keys.KeyS || keys.ArrowDown) cycP -= 1;
  if (keys.KeyD || keys.ArrowRight) cycR += 1;
  if (keys.KeyA || keys.ArrowLeft) cycR -= 1;
  if (mouseSeen && Math.abs(mouseX) + Math.abs(mouseY) > 0.12 && !cycP && !cycR) {
    cycP = clamp(-mouseY * 1.4, -1, 1); cycR = clamp(mouseX * 1.4, -1, 1);
  }
  const pedal = (keys.KeyE ? 1 : 0) - (keys.KeyQ ? 1 : 0);
  if (keys.ShiftLeft || keys.ShiftRight || keys.KeyR) heli.collective = clamp(heli.collective + dt * 0.55, 0, 1);
  if (keys.ControlLeft || keys.ControlRight || keys.KeyF) heli.collective = clamp(heli.collective - dt * 0.55, 0, 1);

  // rotor disc tilts toward cyclic, lagging like a real head
  const targetPitch = cycP * 0.34, targetRoll = cycR * 0.36;
  heli.pitch += (targetPitch - heli.pitch) * Math.min(1, dt * 3.2);
  heli.roll += (targetRoll - heli.roll) * Math.min(1, dt * 3.2);

  // --- wind: steady sea breeze + slow gusts that shove the airframe ---
  const gustWave = Math.sin(game.t * 0.37) * 0.6 + Math.sin(game.t * 1.13 + 2.1) * 0.4;
  game.gust = gustWave;
  game.windSpd = 6 + gustWave * 4.5;
  const windX = Math.sin(game.windDir) * game.windSpd;
  const windZ = Math.cos(game.windDir) * game.windSpd;

  // --- lift: collective, ground effect, vortex ring state ---
  const surf = surfaceAt(heli.x, heli.z);
  const agl = heli.y - surf;
  const groundEffect = agl < 20 ? (1 - agl / 20) * 0.16 : 0;   // cushion near roofs/water
  const hSpeed = Math.hypot(heli.vx, heli.vz);
  const inVRS = heli.vy < -3.6 && hSpeed < 7 && agl > 9 && heli.collective > 0.45;
  game.vrs = clamp(game.vrs + (inVRS ? dt * 0.85 : -dt * 1.6), 0, 1);
  const vrsLoss = game.vrs * 0.38;                               // settling with power
  const fuelFactor = heli.fuel > 0 ? 1 : 0.25;
  const lift = (heli.collective / HOVER_COLL) * 9.81 * (1 + groundEffect - vrsLoss) * fuelFactor;

  // thrust vector tilted by the disc: this is what actually moves a helicopter
  const fwdX = Math.sin(heli.heading), fwdZ = -Math.cos(heli.heading);
  const rightX = Math.cos(heli.heading), rightZ = Math.sin(heli.heading);
  const ax = (fwdX * Math.sin(heli.pitch) + rightX * Math.sin(heli.roll)) * lift;
  const az = (fwdZ * Math.sin(heli.pitch) + rightZ * Math.sin(heli.roll)) * lift;
  const ay = Math.cos(heli.pitch) * Math.cos(heli.roll) * lift - 9.81;

  heli.vx += ax * dt; heli.vz += az * dt; heli.vy += ay * dt;
  // drag toward the moving air mass (hover drift in wind)
  const dragK = 1 - Math.exp(-dt * 0.55);
  heli.vx += (windX - heli.vx) * dragK * 0.55;
  heli.vz += (windZ - heli.vz) * dragK * 0.55;
  heli.vy *= Math.exp(-dt * 0.9);
  if (game.vrs > 0.25) {                                          // buffet in the vortex
    heli.vx += Math.sin(game.t * 31) * game.vrs * dt * 6;
    heli.vz += Math.cos(game.t * 27) * game.vrs * dt * 6;
    game.shake = Math.max(game.shake, game.vrs * 0.7);
  }

  // --- yaw: pedals fight torque that grows with collective ---
  const torque = (heli.collective - HOVER_COLL) * 0.55;
  heli.heading += (pedal * 1.15 - torque) * dt;

  heli.x += heli.vx * dt; heli.z += heli.vz * dt; heli.y += heli.vy * dt;
  heli.x = clamp(heli.x, -1050, 1150); heli.z = clamp(heli.z, -950, 950);
  heli.y = Math.min(heli.y, 340);

  // fuel burns with power demanded
  heli.fuel = Math.max(0, heli.fuel - dt * (0.32 + heli.collective * 0.85));
  if (heli.fuel < 18 && heli.fuel + dt > 18) say('LOW FUEL — plan the last delivery', '#ff9a7a');

  // --- ground contact: gentle touchdown, hard arrival, or a crash ---
  const surfNow = surfaceAt(heli.x, heli.z);
  heli.onGround = false;
  if (heli.y <= surfNow + 2.2) {
    const sink = -heli.vy, drift = Math.hypot(heli.vx, heli.vz);
    if (sink > 6.5 || drift > 17) { crash('Hard arrival at ' + sink.toFixed(1) + ' m/s sink.'); return; }
    if (sink > 0.4 || drift > 2) {
      const gentle = clamp(100 - sink * 16 - drift * 3, 5, 100);
      game.landings.push(gentle);
      if (overPad(heli.x, heli.z) && surfNow > 30) {
        game.score += Math.round(gentle * 2);
        say('Touchdown on the pad — gentleness ' + Math.round(gentle) + '/100  (+' + Math.round(gentle * 2) + ')', '#9fe8b0');
        if (game.aboard) deliverSurvivor();
      } else if (surfNow > 2) say('Set down on a roof. Gentleness ' + Math.round(gentle) + '/100', '#cfe8ff');
      else say(heli.x > SHORE_X ? 'Ditching in the harbour!' : 'Set down in the street.', '#ffb08a');
    }
    heli.y = surfNow + 2.2; heli.vy = Math.max(0, heli.vy);
    heli.vx *= Math.exp(-dt * 6); heli.vz *= Math.exp(-dt * 6);
    heli.onGround = true;
    if (overPad(heli.x, heli.z)) heli.fuel = Math.min(100, heli.fuel + dt * 7); // refuel on the pad
  }

  stepWinch(dt);
}

function crash(why) {
  game.mode = 'crashed'; game.shake = 1.4; game.flash = 1;
  say(why, '#ff8a7a');
}

function deliverSurvivor() {
  game.aboard = false; game.rescued++;
  const bonus = 1000 + Math.round(heli.fuel * 4);
  game.score += bonus;
  say('Survivor delivered to St. Mara (' + game.rescued + '/6)  +' + bonus, '#9fe8b0');
  beep(880, 0.16); setTimeout(() => beep(1174, 0.22), 170);
  if (game.rescued >= SITES.length) {
    const timeBonus = Math.max(0, Math.round(3600 - game.elapsed * 4));
    game.score += timeBonus;
    game.mode = 'done';
    say('ALL SIX SAFE. Time bonus +' + timeBonus, '#ffd98a');
  } else {
    say('Next call: ' + SITES[game.siteIdx].name, '#ffd98a');
  }
}

// ---------- winch rescue ----------
function stepWinch(dt) {
  const site = activeSite();
  const w = game.winch;
  if (!site || game.aboard) { w.state = 'idle'; w.len = Math.max(0, w.len - dt * 14); return; }
  const d = dist2d(heli.x, heli.z, site.x, site.z);
  const heightAbove = heli.y - site.y;
  const speed = Math.hypot(heli.vx, heli.vz);
  const inWindow = d < 48 && heightAbove > 11 && heightAbove < 52 && speed < 9 && !heli.onGround;

  if (w.state === 'idle') {
    w.len = Math.max(0, w.len - dt * 14);
    if (keys.Space && inWindow) { w.state = 'lower'; w.prog = 0; say('Winch running — hold the hover…', '#ffd98a'); beep(660, 0.12); }
  } else if (w.state === 'lower' || w.state === 'raise') {
    if (d > 82 || heightAbove > 70) {           // cable snags / parts
      w.state = 'idle'; w.prog = 0; w.len = 0;
      say('Winch cable parted — drifted too far. Reposition and retry.', '#ff9a7a'); beep(220, 0.3);
      return;
    }
    if (!inWindow && d > 55) { w.state = 'paused'; say('Winch paused — drifting off station', '#ffb08a'); return; }
    w.prog += dt / (w.state === 'lower' ? 3.2 : 4.4);
    w.len = w.state === 'lower' ? w.prog * heightAbove : (1 - w.prog) * heightAbove;
    if (Math.floor(w.prog * 10) !== Math.floor((w.prog - dt * 0.25) * 10)) beep(990, 0.05);
    if (w.prog >= 1) {
      if (w.state === 'lower') { w.state = 'raise'; w.prog = 0; say('Survivor on the hook — coming up', '#9fe8b0'); }
      else {
        w.state = 'idle'; w.prog = 0; w.len = 0;
        game.aboard = true; game.siteIdx++;
        game.score += 600;
        say('Aboard: ' + site.who + '. Fly them to St. Mara helipad. (+600)', '#9fe8b0');
        beep(1174, 0.18);
      }
    }
  } else if (w.state === 'paused') {
    if (d > 82) { w.state = 'idle'; w.prog = 0; w.len = 0; say('Winch cable parted.', '#ff9a7a'); }
    else if (inWindow) { w.state = 'lower'; say('Back on station — winch resuming', '#cfe8ff'); }
  }
}

// ---------- camera + projection ----------
const cam = { x: 0, y: 90, z: 0, yaw: 0, pitch: 0.16 };
function updateCamera(dt) {
  if (game.camera === 'cockpit') {
    cam.x = heli.x; cam.y = heli.y + 1.2; cam.z = heli.z;
    cam.yaw = heli.heading; cam.pitch = 0.05 + heli.pitch * 0.55;
  } else {
    const back = 46, up = 17;
    const tx = heli.x - Math.sin(heli.heading) * back;
    const tz = heli.z + Math.cos(heli.heading) * back;
    const ty = heli.y + up;
    const k = game.shot ? 1 : Math.min(1, dt * 4.5);
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.z += (tz - cam.z) * k;
    cam.yaw += angNorm(heli.heading - cam.yaw) * Math.min(1, dt * 3.4 + (game.shot ? 1 : 0));
    cam.pitch = 0.17 + heli.pitch * 0.3;
  }
  if (game.shake > 0) game.shake = Math.max(0, game.shake - dt * 1.8);
}
// project world point -> {x,y,z(depth)} or null when behind
function proj(x, y, z) {
  const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
  const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
  const right = dx * cy + dz * sy;
  const fwd = dx * sy - dz * cy;
  if (fwd < 2.5) return null;
  const f = H * 0.92;
  let sx = W / 2 + (right / fwd) * f;
  let syy = H / 2 - ((dy / fwd) + Math.tan(cam.pitch)) * f;
  if (game.shake > 0) { sx += Math.sin(game.t * 47) * game.shake * 7; syy += Math.cos(game.t * 53) * game.shake * 6; }
  return { x: sx, y: syy, z: fwd };
}
function poly(pts, fill) {
  ctx.beginPath();
  let started = false;
  for (const p of pts) {
    if (!p) return;
    if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
}
function line3(a, b, col, width) {
  const pa = proj(a[0], a[1], a[2]), pb = proj(b[0], b[1], b[2]);
  if (!pa || !pb) return;
  ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
  ctx.strokeStyle = col; ctx.lineWidth = width || 1; ctx.stroke();
}
function shade(base, f) {
  return 'rgb(' + Math.round(base[0] * f) + ',' + Math.round(base[1] * f) + ',' + Math.round(base[2] * f) + ')';
}

// ---------- scene ----------
function drawSky() {
  const g = ctx.createLinearGradient(0, 0, 0, H * 0.72);
  g.addColorStop(0, '#060d1f'); g.addColorStop(0.55, '#0d1d38'); g.addColorStop(1, '#27405e');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // moon behind storm cloud
  const mx = W * 0.66 - Math.sin(cam.yaw) * 60, my = 92;
  const mg = ctx.createRadialGradient(mx, my, 4, mx, my, 90);
  mg.addColorStop(0, 'rgba(235,242,255,0.95)'); mg.addColorStop(0.18, 'rgba(200,216,240,0.55)'); mg.addColorStop(1, 'rgba(200,216,240,0)');
  ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(mx, my, 90, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#e8eef7'; ctx.beginPath(); ctx.arc(mx, my, 21, 0, 6.29); ctx.fill();
  ctx.fillStyle = 'rgba(160,175,200,0.5)';
  ctx.beginPath(); ctx.arc(mx - 7, my + 4, 4.5, 0, 6.29); ctx.arc(mx + 8, my - 6, 3.2, 0, 6.29); ctx.fill();
  // drifting storm clouds
  ctx.fillStyle = 'rgba(16,26,44,0.55)';
  for (let i = 0; i < 9; i++) {
    const cx = ((i * 263 + game.t * (7 + i)) % (W + 420)) - 210;
    const cy = 34 + (i % 4) * 30;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 150 + (i % 3) * 55, 22 + (i % 3) * 7, 0, 0, 6.29);
    ctx.ellipse(cx + 80, cy + 12, 110, 17, 0, 0, 6.29);
    ctx.fill();
  }
  // distant headland silhouette across the bay
  ctx.fillStyle = 'rgba(10,20,36,0.55)';
  ctx.beginPath(); ctx.moveTo(0, H * 0.37);
  for (let x = 0; x <= W; x += 64) ctx.lineTo(x, H * 0.37 - 14 - 26 * Math.abs(Math.sin(x * 0.004 + cam.yaw * 2)));
  ctx.lineTo(W, H * 0.385); ctx.lineTo(0, H * 0.385); ctx.closePath(); ctx.fill();
  // storm lightning: a double flash every ~11 s that lights the cloud deck
  // and briefly silhouettes the headland — pure weather, no gameplay effect,
  // but it sells the night the rescue is flown in
  const cycle = game.t % 11;
  const flashEnv = cycle < 0.09 ? cycle / 0.09
    : cycle < 0.22 ? 1 - (cycle - 0.09) / 0.13
    : cycle < 0.34 ? 0.65 * (1 - (cycle - 0.22) / 0.12)
    : 0;
  if (flashEnv > 0.01) {
    const lx = W * (0.22 + 0.5 * ((Math.floor(game.t / 11) * 0.37) % 1));
    const lg = ctx.createRadialGradient(lx, 60, 10, lx, 60, 620);
    lg.addColorStop(0, 'rgba(210,228,255,' + 0.5 * flashEnv + ')');
    lg.addColorStop(0.5, 'rgba(150,180,235,' + 0.22 * flashEnv + ')');
    lg.addColorStop(1, 'rgba(150,180,235,0)');
    ctx.fillStyle = lg; ctx.fillRect(0, 0, W, H * 0.62);
    // forked bolt behind the clouds
    ctx.strokeStyle = 'rgba(235,244,255,' + 0.85 * flashEnv + ')';
    ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    ctx.beginPath();
    let bx = lx, by = 26;
    ctx.moveTo(bx, by);
    for (let i = 0; i < 6; i++) {
      bx += Math.sin(i * 2.7 + Math.floor(game.t / 11)) * 26;
      by += 34;
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(lx + 8, 110); ctx.lineTo(lx + 52, 168); ctx.lineTo(lx + 44, 216);
    ctx.stroke();
  }
}

function drawGroundAndSea() {
  const R = 1500;
  // sea (east) with moonlit sheen
  poly([proj(SHORE_X, 0, cam.z - R), proj(cam.x + R, 0, cam.z - R), proj(cam.x + R, 0, cam.z + R), proj(SHORE_X, 0, cam.z + R)], '#0a2438');
  // city ground (west)
  poly([proj(cam.x - R, 0, cam.z - R), proj(SHORE_X, 0, cam.z - R), proj(SHORE_X, 0, cam.z + R), proj(cam.x - R, 0, cam.z + R)], '#101826');
  // flooded streets: wet asphalt sheen + street grid
  ctx.lineCap = 'round';
  for (let x = -880; x <= 330; x += 110) {
    if (Math.abs(x - cam.x) > 900) continue;
    line3([x, 0.15, cam.z - 900], [x, 0.15, cam.z + 900], 'rgba(52,72,102,0.85)', 3);
  }
  for (let z = -880; z <= 880; z += 110) {
    if (Math.abs(z - cam.z) > 900) continue;
    line3([cam.x - 900, 0.15, z], [SHORE_X, 0.15, z], 'rgba(52,72,102,0.85)', 3);
  }
  // quay wall + promenade lights strip
  line3([SHORE_X, 1.2, cam.z - 1000], [SHORE_X, 1.2, cam.z + 1000], 'rgba(140,170,205,0.7)', 2);
  // wave crests + light reflections on the water
  for (let i = 0; i < 90; i++) {
    const wx = SHORE_X + 30 + ((i * 173) % 760);
    const wz = cam.z - 700 + ((i * 389 + Math.floor(game.t * 14)) % 1400);
    const p = proj(wx, 0.3, wz);
    if (!p || p.x < -40 || p.x > W + 40) continue;
    const len = clamp(900 / p.z, 2, 26);
    ctx.strokeStyle = i % 5 === 0 ? 'rgba(255,205,130,0.5)' : 'rgba(150,195,235,0.34)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(p.x - len / 2, p.y); ctx.lineTo(p.x + len / 2, p.y); ctx.stroke();
  }
  // street lamps as warm pinpoints
  for (const l of lamps) {
    const d = dist2d(l.x, l.z, cam.x, cam.z);
    if (d > 850) continue;
    const p = proj(l.x, 7, l.z);
    if (!p || p.x < -10 || p.x > W + 10 || p.y < 0 || p.y > H) continue;
    const r = clamp(260 / p.z, 0.7, 3.4);
    ctx.fillStyle = l.quay ? 'rgba(170,220,255,0.95)' : 'rgba(255,196,110,0.95)';
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.29); ctx.fill();
    if (p.z < 380) { ctx.fillStyle = 'rgba(255,190,100,0.14)'; ctx.beginPath(); ctx.arc(p.x, p.y, r * 4.2, 0, 6.29); ctx.fill(); }
  }
}

function drawBuilding(b) {
  const d = dist2d(b.x, b.z, cam.x, cam.z);
  if (d > 1250) return null;
  const hw = b.w / 2, hd = b.d / 2;
  const corners = [
    [b.x - hw, b.z - hd], [b.x + hw, b.z - hd], [b.x + hw, b.z + hd], [b.x - hw, b.z + hd],
  ];
  const base = b.hospital ? [96, 116, 142] : [58 + b.tone * 44, 72 + b.tone * 40, 102 + b.tone * 46];
  const faces = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], c = corners[(i + 1) % 4];
    const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2;
    // outward normal vs camera
    const nx = mx - b.x, nz = mz - b.z;
    if ((cam.x - mx) * nx + (cam.z - mz) * nz <= 0) continue;
    const light = 0.52 + 0.3 * Math.abs(nx) / (hw + 1) + (nz > 0 ? 0.12 : 0);
    faces.push({
      depth: dist2d(mx, mz, cam.x, cam.z),
      pts: [proj(a[0], 0, a[1]), proj(c[0], 0, c[1]), proj(c[0], b.h, c[1]), proj(a[0], b.h, a[1])],
      col: shade(base, light), a, c, nx, nz,
    });
  }
  const top = {
    depth: d, roof: true, b,
    pts: corners.map(cn => proj(cn[0], b.h, cn[1])),
    col: shade(base, 1.0),
  };
  return { faces, top, b, d };
}

function drawWindows(face, b) {
  if (face.depth > 720 || !face.pts[0] || !face.pts[3]) return;
  const [bl, br, tr, tl] = face.pts;
  if (!bl || !br || !tr || !tl) return;
  const cols = b.cols, rows = b.rows;
  const warm = ['rgba(255,205,125,', 'rgba(255,225,170,', 'rgba(190,225,255,'];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = b.wins[(r * cols + c) % b.wins.length];
      if (v < 0.34) continue;                       // dark window
      const u = (c + 0.5) / cols, vv = (r + 0.5) / rows;
      const x = lerp(lerp(bl.x, br.x, u), lerp(tl.x, tr.x, u), vv);
      const y = lerp(lerp(bl.y, br.y, u), lerp(tl.y, tr.y, u), vv);
      const s = clamp(540 / face.depth, 1.2, 7);
      const flicker = v > 0.93 ? 0.55 + 0.45 * Math.sin(game.t * 9 + v * 40) : 1;
      ctx.fillStyle = warm[Math.floor(v * 3) % 3] + (0.88 * flicker) + ')';
      ctx.fillRect(x - s / 2, y - s * 0.7, s, s * 1.4);
    }
  }
}

function drawRoofKit(b) {
  const p = proj(b.x, b.h, b.z);
  if (!p || p.z > 800) return;
  const s = clamp(2400 / p.z, 2, 30);
  if (b.hospital) {
    // helipad: lit circle + H + corner strobes
    const c = proj(HOSPITAL.x, HOSPITAL.roof + 0.4, HOSPITAL.z);
    const e = proj(HOSPITAL.x + 30, HOSPITAL.roof + 0.4, HOSPITAL.z);
    if (c && e) {
      const rx = Math.abs(e.x - c.x), ry = rx * 0.34;
      ctx.strokeStyle = 'rgba(120,255,170,0.95)'; ctx.lineWidth = clamp(300 / c.z, 1, 4);
      ctx.beginPath(); ctx.ellipse(c.x, c.y, rx, ry, 0, 0, 6.29); ctx.stroke();
      ctx.fillStyle = 'rgba(220,255,230,0.95)';
      ctx.font = 'bold ' + Math.round(clamp(5200 / c.z, 8, 54)) + 'px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('H', c.x, c.y);
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * 6.283;
        const sp = proj(HOSPITAL.x + Math.cos(a) * 30, HOSPITAL.roof + 0.6, HOSPITAL.z + Math.sin(a) * 30);
        if (sp) { ctx.fillStyle = (Math.floor(game.t * 2 + i) % 2) ? '#7dffb0' : '#1d5c38'; ctx.beginPath(); ctx.arc(sp.x, sp.y, clamp(200 / sp.z, 1, 3.5), 0, 6.29); ctx.fill(); }
      }
    }
    // red cross sign on the roof edge
    const rp = proj(b.x - 44, b.h + 7, b.z - 40);
    if (rp) {
      const rs = clamp(900 / rp.z, 3, 16);
      ctx.fillStyle = '#ff4a4a';
      ctx.fillRect(rp.x - rs * 0.32, rp.y - rs, rs * 0.64, rs * 2);
      ctx.fillRect(rp.x - rs, rp.y - rs * 0.32, rs * 2, rs * 0.64);
    }
    return;
  }
  // water tanks, AC boxes, antenna with red beacon
  if (b.roofKit > 0.35) {
    const tp = proj(b.x + b.w * 0.22, b.h + 4, b.z - b.d * 0.18);
    if (tp) { ctx.fillStyle = 'rgba(96,74,58,0.95)'; ctx.fillRect(tp.x - s * 0.4, tp.y - s * 0.8, s * 0.8, s * 0.8); ctx.fillStyle = 'rgba(70,52,40,0.95)'; ctx.beginPath(); ctx.moveTo(tp.x - s * 0.46, tp.y - s * 0.8); ctx.lineTo(tp.x, tp.y - s * 1.25); ctx.lineTo(tp.x + s * 0.46, tp.y - s * 0.8); ctx.closePath(); ctx.fill(); }
  }
  if (b.roofKit > 0.62 && b.h > 46) {
    const ap = proj(b.x, b.h + 15, b.z);
    if (ap && p) {
      ctx.strokeStyle = 'rgba(150,170,200,0.8)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(ap.x, ap.y); ctx.stroke();
      const blink = Math.sin(game.t * 2.6 + b.x) > 0.2;
      ctx.fillStyle = blink ? '#ff5252' : 'rgba(120,30,30,0.8)';
      ctx.beginPath(); ctx.arc(ap.x, ap.y, clamp(220 / ap.z, 1.2, 4), 0, 6.29); ctx.fill();
    }
  }
}

function drawBridgeAndHarbour() {
  // causeway bridge east across the bay at z = 400
  const deckY = 24;
  const items = [];
  items.push({ depth: 9999, fn: () => {
    poly([proj(300, deckY, 386), proj(980, deckY, 386), proj(980, deckY, 414), proj(300, deckY, 414)], '#2c3e57');
    poly([proj(300, deckY - 3, 386), proj(980, deckY - 3, 386), proj(980, deckY, 386), proj(300, deckY, 386)], '#1d2c42');
    for (let x = 340; x <= 960; x += 62) {
      line3([x, 0, 392], [x, deckY, 392], 'rgba(90,115,150,0.9)', 3);
      line3([x, 0, 408], [x, deckY, 408], 'rgba(90,115,150,0.9)', 3);
      const lp = proj(x, deckY + 8, 400);
      if (lp) { ctx.fillStyle = 'rgba(255,210,140,0.95)'; ctx.beginPath(); ctx.arc(lp.x, lp.y, clamp(240 / lp.z, 0.8, 3), 0, 6.29); ctx.fill(); }
    }
    // two pylons with stay cables
    for (const px of [470, 760]) {
      line3([px, 0, 400], [px, 74, 400], 'rgba(170,195,225,0.95)', 4);
      for (let i = -3; i <= 3; i++) if (i) line3([px, 72, 400], [px + i * 42, deckY, 400], 'rgba(150,180,215,0.45)', 1);
      const bp = proj(px, 76, 400);
      if (bp && Math.sin(game.t * 3) > 0) { ctx.fillStyle = '#ff5252'; ctx.beginPath(); ctx.arc(bp.x, bp.y, 3, 0, 6.29); ctx.fill(); }
    }
    // a stalled car with hazards at the rescue pylon
    const cp = proj(470, deckY + 1.6, 404);
    if (cp) {
      const s = clamp(1400 / cp.z, 2, 14);
      ctx.fillStyle = '#c8d4e2'; ctx.fillRect(cp.x - s, cp.y - s * 0.45, s * 2, s * 0.5);
      ctx.fillStyle = Math.floor(game.t * 2.4) % 2 ? '#ffb03a' : '#6b4a18';
      ctx.beginPath(); ctx.arc(cp.x - s, cp.y - s * 0.2, s * 0.22, 0, 6.29); ctx.arc(cp.x + s, cp.y - s * 0.2, s * 0.22, 0, 6.29); ctx.fill();
    }
  }});
  // harbour cranes on the quay
  for (const cz of [-420, -60, 300]) {
    items.push({ depth: dist2d(345, cz, cam.x, cam.z), fn: () => {
      line3([345, 0, cz], [345, 52, cz], 'rgba(200,150,80,0.9)', 4);
      line3([345, 52, cz], [430, 58, cz], 'rgba(200,150,80,0.9)', 3);
      line3([430, 58, cz], [430, 26 + Math.sin(game.t * 0.7 + cz) * 3, cz], 'rgba(220,190,140,0.7)', 1.4);
      const bp = proj(345, 55, cz);
      if (bp) { ctx.fillStyle = Math.sin(game.t * 2.2 + cz) > 0 ? '#ffb03a' : '#5c431c'; ctx.beginPath(); ctx.arc(bp.x, bp.y, 3, 0, 6.29); ctx.fill(); }
    }});
  }
  // boats bobbing at anchor, cabin lights, reflections
  for (const bt of boats) {
    const d = dist2d(bt.x, bt.z, cam.x, cam.z);
    if (d > 1100) continue;
    items.push({ depth: d, fn: () => {
      const bobY = Math.sin(game.t * 1.3 + bt.bob) * 0.55;
      const ca = Math.cos(bt.a), sa = Math.sin(bt.a), L = 11 * bt.s, Wd = 3.4 * bt.s;
      const corner = (lx, lz, y) => proj(bt.x + lx * ca - lz * sa, y + bobY, bt.z + lx * sa + lz * ca);
      poly([corner(-L, -Wd, 0.4), corner(L, -Wd, 0.4), corner(L * 0.82, Wd, 0.4), corner(-L, Wd, 0.4)], bt.hue > 0.5 ? '#5a3d34' : '#33475e');
      poly([corner(-L * 0.25, -Wd * 0.7, 3.4 * bt.s), corner(L * 0.3, -Wd * 0.7, 3.4 * bt.s), corner(L * 0.3, Wd * 0.7, 3.4 * bt.s), corner(-L * 0.25, Wd * 0.7, 3.4 * bt.s)], '#8fa3b8');
      const lp = corner(0, 0, 5.2 * bt.s);
      if (lp) { ctx.fillStyle = 'rgba(255,220,150,0.95)'; ctx.beginPath(); ctx.arc(lp.x, lp.y, clamp(200 / lp.z, 0.8, 3), 0, 6.29); ctx.fill(); }
      const rp = proj(bt.x, 0.2, bt.z);
      if (rp) { ctx.strokeStyle = 'rgba(255,205,130,0.28)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(rp.x - clamp(700 / rp.z, 2, 18), rp.y + 3); ctx.lineTo(rp.x + clamp(700 / rp.z, 2, 18), rp.y + 3); ctx.stroke(); }
    }});
  }
  // cargo ship Alba + fishing boat Kestrel + lighthouse (rescue sites get detail)
  items.push({ depth: dist2d(580, 90, cam.x, cam.z), fn: () => drawShip() });
  items.push({ depth: dist2d(640, -300, cam.x, cam.z), fn: () => drawFishingBoat() });
  items.push({ depth: dist2d(850, 560, cam.x, cam.z), fn: () => drawLighthouse() });
  return items;
}

function drawShip() {
  const x = 580, z = 90;
  poly([proj(x - 95, 2, z - 17), proj(x + 95, 2, z - 17), proj(x + 80, 2, z + 17), proj(x - 95, 2, z + 17)], '#3c2f33');
  poly([proj(x - 95, 13, z - 17), proj(x + 95, 13, z - 17), proj(x + 95, 2, z - 17), proj(x - 95, 2, z - 17)], '#54383c');
  poly([proj(x - 95, 13, z + 17), proj(x + 95, 13, z + 17), proj(x + 95, 2, z + 17), proj(x - 95, 2, z + 17)], '#463034');
  // container stacks
  const cols = ['#7a4a3a', '#3a5a7a', '#4a7a5a', '#8a6a3a', '#5a4a7a'];
  for (let i = 0; i < 7; i++) for (let j = 0; j < 2; j++) {
    const cx = x - 70 + i * 19, cz = z - 8 + j * 16, top = 13 + ((i + j) % 3) * 5.5;
    poly([proj(cx - 8, top, cz - 7), proj(cx + 8, top, cz - 7), proj(cx + 8, top, cz + 7), proj(cx - 8, top, cz + 7)], cols[(i + j * 2) % 5]);
    poly([proj(cx - 8, 13, cz + 7), proj(cx + 8, 13, cz + 7), proj(cx + 8, top, cz + 7), proj(cx - 8, top, cz + 7)], shade([70, 60, 60], 0.8));
  }
  // superstructure + smoke
  poly([proj(x + 62, 34, z - 13), proj(x + 88, 34, z - 13), proj(x + 88, 34, z + 13), proj(x + 62, 34, z + 13)], '#aebccb');
  poly([proj(x + 62, 13, z + 13), proj(x + 88, 13, z + 13), proj(x + 88, 34, z + 13), proj(x + 62, 34, z + 13)], '#7e8fa3');
  for (let i = 0; i < 6; i++) {
    const sp = proj(x + 76 + i * 7 + Math.sin(game.t + i) * 2, 40 + i * 5, z);
    if (sp) { ctx.fillStyle = 'rgba(120,130,145,' + (0.34 - i * 0.045) + ')'; ctx.beginPath(); ctx.arc(sp.x, sp.y, clamp(1600 / sp.z, 3, 22) * (1 + i * 0.25), 0, 6.29); ctx.fill(); }
  }
}

function drawFishingBoat() {
  const x = 640, z = -300, bobY = Math.sin(game.t * 1.6) * 0.8;
  poly([proj(x - 16, 1 + bobY, z - 5), proj(x + 18, 1 + bobY, z - 5), proj(x + 13, 1 + bobY, z + 5), proj(x - 16, 1 + bobY, z + 5)], '#274b5e');
  poly([proj(x - 16, 4.4 + bobY, z + 5), proj(x + 15, 4.4 + bobY, z + 5), proj(x + 13, 1 + bobY, z + 5), proj(x - 16, 1 + bobY, z + 5)], '#35637c');
  poly([proj(x - 8, 9 + bobY, z - 4), proj(x + 2, 9 + bobY, z - 4), proj(x + 2, 9 + bobY, z + 4), proj(x - 8, 9 + bobY, z + 4)], '#c4cfda');
  line3([x + 6, 4 + bobY, z], [x + 6, 17 + bobY, z], 'rgba(200,210,220,0.9)', 2);
  const lp = proj(x + 6, 17.5 + bobY, z);
  if (lp) { ctx.fillStyle = Math.floor(game.t * 1.8) % 2 ? '#ff5252' : '#7a2020'; ctx.beginPath(); ctx.arc(lp.x, lp.y, 3.4, 0, 6.29); ctx.fill(); }
}

function drawLighthouse() {
  const x = 850, z = 560;
  poly([proj(x - 34, 0, z - 26), proj(x + 36, 0, z - 20), proj(x + 28, 0, z + 30), proj(x - 30, 0, z + 26)], '#232e3d');
  const bands = ['#d8dee6', '#b03a3a', '#d8dee6', '#b03a3a', '#d8dee6'];
  for (let i = 0; i < 5; i++) {
    const y0 = 2 + i * 4.4, y1 = y0 + 4.4, r0 = 6.4 - i * 0.55, r1 = 6.4 - (i + 1) * 0.55;
    poly([proj(x - r0, y0, z), proj(x + r0, y0, z), proj(x + r1, y1, z), proj(x - r1, y1, z)], bands[i]);
  }
  const lampP = proj(x, 26.5, z);
  if (lampP) {
    ctx.fillStyle = '#2a3442'; ctx.fillRect(lampP.x - 7, lampP.y - 9, 14, 11);
    const sweep = game.t * 0.55;
    const bx = lampP.x + Math.cos(sweep) * 340, by = lampP.y + Math.sin(sweep) * 46 + 26;
    const grad = ctx.createLinearGradient(lampP.x, lampP.y, bx, by);
    grad.addColorStop(0, 'rgba(255,240,190,0.5)'); grad.addColorStop(1, 'rgba(255,240,190,0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.moveTo(lampP.x, lampP.y); ctx.lineTo(bx, by - 26); ctx.lineTo(bx, by + 26); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff3c4'; ctx.beginPath(); ctx.arc(lampP.x, lampP.y - 3, 5, 0, 6.29); ctx.fill();
  }
}

// ---------- rescue markers + survivor figures ----------
function drawSiteMarkers() {
  SITES.forEach((s, i) => {
    const done = i < game.siteIdx || (game.aboard && i === game.siteIdx - 1);
    const active = i === game.siteIdx && !game.aboard;
    const p = proj(s.x, s.y, s.z);
    if (!p) return;
    if (active) {
      // pulsing beacon column + ring so the call reads across the city
      const top = proj(s.x, s.y + 58, s.z);
      if (top) {
        const g = ctx.createLinearGradient(p.x, p.y, top.x, top.y);
        g.addColorStop(0, 'rgba(255,170,60,0.2)'); g.addColorStop(1, 'rgba(255,170,60,0)');
        ctx.fillStyle = g;
        const wHalf = clamp(1500 / p.z, 2, 14);
        ctx.beginPath();
        ctx.moveTo(p.x - wHalf, p.y); ctx.lineTo(p.x + wHalf, p.y);
        ctx.lineTo(top.x + wHalf * 0.4, top.y); ctx.lineTo(top.x - wHalf * 0.4, top.y);
        ctx.closePath(); ctx.fill();
      }
      const pulse = 1 + Math.sin(game.t * 4) * 0.16;
      const e = proj(s.x + 30 * pulse, s.y + 0.5, s.z);
      if (e) {
        ctx.strokeStyle = 'rgba(255,180,70,0.95)'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.ellipse(p.x, p.y, Math.abs(e.x - p.x), Math.abs(e.x - p.x) * 0.34, 0, 0, 6.29); ctx.stroke();
      }
      // flare the survivor is waving
      const fp = proj(s.x, s.y + 3.2, s.z);
      if (fp) {
        const fg = ctx.createRadialGradient(fp.x, fp.y, 1, fp.x, fp.y, 34);
        fg.addColorStop(0, 'rgba(255,120,60,0.95)'); fg.addColorStop(1, 'rgba(255,120,60,0)');
        ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(fp.x, fp.y, 34, 0, 6.29); ctx.fill();
        ctx.fillStyle = '#ffd9a0'; ctx.beginPath(); ctx.arc(fp.x, fp.y, 3.2, 0, 6.29); ctx.fill();
      }
      drawPerson(s.x, s.y, s.z, 1, true);
      // range tag
      const d = Math.round(dist2d(heli.x, heli.z, s.x, s.z));
      ctx.font = 'bold 15px Arial'; ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(5,12,22,0.72)';
      const label = 'RESCUE ' + (i + 1) + ' · ' + d + ' m';
      const tw = ctx.measureText(label).width + 18;
      ctx.fillRect(p.x - tw / 2, p.y - 86, tw, 24);
      ctx.fillStyle = '#ffcf8a'; ctx.fillText(label, p.x, p.y - 69);
    } else if (!done && p.z < 900) {
      ctx.fillStyle = 'rgba(255,180,90,0.55)';
      ctx.beginPath(); ctx.arc(p.x, p.y - 14, 3, 0, 6.29); ctx.fill();
    }
  });
  // hospital direction tag when carrying
  if (game.aboard) {
    const p = proj(HOSPITAL.x, HOSPITAL.roof + 16, HOSPITAL.z);
    if (p) {
      const d = Math.round(dist2d(heli.x, heli.z, HOSPITAL.x, HOSPITAL.z));
      ctx.font = 'bold 15px Arial'; ctx.textAlign = 'center';
      const label = '✚ ST. MARA PAD · ' + d + ' m';
      const tw = ctx.measureText(label).width + 18;
      ctx.fillStyle = 'rgba(5,20,14,0.78)'; ctx.fillRect(p.x - tw / 2, p.y - 40, tw, 24);
      ctx.fillStyle = '#9fe8b0'; ctx.fillText(label, p.x, p.y - 23);
    }
  }
}

function drawPerson(x, y, z, scale, waving) {
  const p = proj(x, y, z);
  if (!p || p.z > 620) return;
  const s = clamp(1500 / p.z, 2, 26) * (scale || 1);
  ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = Math.max(1.6, s * 0.16); ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y - s * 0.62);                       // legs/body
  const wave = waving ? Math.sin(game.t * 7) * s * 0.22 : 0;
  ctx.moveTo(p.x, p.y - s * 0.52); ctx.lineTo(p.x - s * 0.34, p.y - s * 0.95 + wave); // arm up
  ctx.moveTo(p.x, p.y - s * 0.52); ctx.lineTo(p.x + s * 0.3, p.y - s * 0.2);
  ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - s * 0.2, p.y + s * 0.02);
  ctx.stroke();
  ctx.fillStyle = '#f6d7b0';
  ctx.beginPath(); ctx.arc(p.x, p.y - s * 0.78, s * 0.17, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#e2483d';                                                    // life vest
  ctx.fillRect(p.x - s * 0.16, p.y - s * 0.62, s * 0.32, s * 0.34);
}

// ---------- the helicopter (chase view) + spotlight + winch ----------
function heliScreenPos() {
  if (game.camera === 'cockpit') return { x: W / 2, y: H * 0.62, z: 30 };
  return proj(heli.x, heli.y, heli.z) || { x: W / 2, y: H / 2, z: 46 };
}

function drawSpotlight() {
  if (!game.spotlight) return;
  const hp = heliScreenPos();
  // pool of light on the surface ahead-below, sweeping with heading + a slow scan
  const scan = Math.sin(game.t * 0.8) * 0.35;
  const tx = heli.x + Math.sin(heli.heading + scan) * 58;
  const tz = heli.z - Math.cos(heli.heading + scan) * 58;
  const ty = surfaceAt(tx, tz);
  const tp = proj(tx, ty + 0.4, tz);
  if (!tp) return;
  const grad = ctx.createLinearGradient(hp.x, hp.y, tp.x, tp.y);
  grad.addColorStop(0, 'rgba(255,246,210,0.34)');
  grad.addColorStop(1, 'rgba(255,246,210,0.05)');
  ctx.fillStyle = grad;
  const half = clamp(5200 / tp.z, 14, 120);
  ctx.beginPath();
  ctx.moveTo(hp.x, hp.y);
  ctx.lineTo(tp.x - half, tp.y);
  ctx.lineTo(tp.x + half, tp.y);
  ctx.closePath(); ctx.fill();
  const pool = ctx.createRadialGradient(tp.x, tp.y, 2, tp.x, tp.y, half);
  pool.addColorStop(0, 'rgba(255,248,220,0.55)'); pool.addColorStop(1, 'rgba(255,248,220,0)');
  ctx.fillStyle = pool;
  ctx.beginPath(); ctx.ellipse(tp.x, tp.y, half, half * 0.36, 0, 0, 6.29); ctx.fill();
  // rain sparkles inside the beam
  ctx.fillStyle = 'rgba(255,250,230,0.8)';
  for (let i = 0; i < 26; i++) {
    const f = ((i * 37 + Math.floor(game.t * 22)) % 100) / 100;
    const px = lerp(hp.x, tp.x, f) + Math.sin(i * 12.9) * half * f * 0.7;
    const py = lerp(hp.y, tp.y, f) + ((i * 53) % 17) - 8;
    ctx.fillRect(px, py, 1.8, 1.8);
  }
}

function drawWinchCable() {
  const w = game.winch;
  if (w.state === 'idle' && w.len < 1) return;
  const site = SITES[Math.min(game.siteIdx, SITES.length - 1)];
  const hp = heliScreenPos();
  const hookY = heli.y - Math.max(2, w.len);
  const hook = proj(heli.x + Math.sin(game.t * 1.7) * 1.6, hookY, heli.z + Math.cos(game.t * 1.3) * 1.6);
  if (!hook) return;
  ctx.strokeStyle = 'rgba(230,238,248,0.92)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(hp.x + 14, hp.y + 16); ctx.lineTo(hook.x, hook.y); ctx.stroke();
  ctx.fillStyle = '#ffd98a';
  ctx.beginPath(); ctx.arc(hook.x, hook.y, 4, 0, 6.29); ctx.fill();
  if (w.state === 'raise' || w.state === 'paused') {
    // survivor in the strop, swinging gently under the aircraft
    const px = heli.x + Math.sin(game.t * 1.7) * 1.6, pz = heli.z + Math.cos(game.t * 1.3) * 1.6;
    drawPerson(px, hookY - 3.4, pz, 1.15, false);
  }
  if (site) { /* cable target ring drawn by markers */ }
}

function drawHelicopter() {
  if (game.camera === 'cockpit') return;
  const p = heliScreenPos();
  const s = clamp(5200 / p.z, 40, 150);          // fuselage scale
  const rollVis = -heli.roll * 0.85, pitchVis = heli.pitch * 0.5;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(rollVis);
  ctx.scale(1, 1 - Math.abs(pitchVis) * 0.35);
  // downwash ring on the surface when low (ground effect made visible)
  // tail boom + fin + tail rotor
  ctx.fillStyle = '#c93b32';
  ctx.beginPath();
  ctx.moveTo(-s * 0.1, -s * 0.06); ctx.lineTo(-s * 1.55, -s * 0.3);
  ctx.lineTo(-s * 1.55, -s * 0.12); ctx.lineTo(-s * 0.1, s * 0.14);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#a82c25';
  ctx.beginPath();
  ctx.moveTo(-s * 1.62, -s * 0.62); ctx.lineTo(-s * 1.34, -s * 0.6);
  ctx.lineTo(-s * 1.4, -s * 0.05); ctx.lineTo(-s * 1.64, -s * 0.08);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(220,230,242,0.75)'; ctx.lineWidth = 2.4;
  const tr = game.t * 55;
  ctx.beginPath();
  ctx.moveTo(-s * 1.5 + Math.cos(tr) * s * 0.3, -s * 0.34 + Math.sin(tr) * s * 0.3);
  ctx.lineTo(-s * 1.5 - Math.cos(tr) * s * 0.3, -s * 0.34 - Math.sin(tr) * s * 0.3);
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = 'bold ' + Math.round(s * 0.17) + 'px Arial'; ctx.textAlign = 'center';
  ctx.fillText('RESCUE', -s * 0.86, -s * 0.1);
  // fuselage: white rescue scheme, red cheatline, big windows
  const bodyGrad = ctx.createLinearGradient(0, -s * 0.55, 0, s * 0.5);
  bodyGrad.addColorStop(0, '#f4f7fa'); bodyGrad.addColorStop(0.62, '#d7e0ea'); bodyGrad.addColorStop(1, '#9fb2c6');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(-s * 0.55, -s * 0.28);
  ctx.quadraticCurveTo(s * 0.15, -s * 0.62, s * 0.72, -s * 0.34);
  ctx.quadraticCurveTo(s * 1.05, -s * 0.05, s * 0.92, s * 0.3);
  ctx.quadraticCurveTo(s * 0.4, s * 0.52, -s * 0.3, s * 0.42);
  ctx.quadraticCurveTo(-s * 0.68, s * 0.3, -s * 0.55, -s * 0.28);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#d23c31';
  ctx.beginPath();
  ctx.moveTo(-s * 0.58, s * 0.08); ctx.lineTo(s * 0.98, s * 0.02);
  ctx.lineTo(s * 0.92, s * 0.3); ctx.lineTo(-s * 0.5, s * 0.34);
  ctx.closePath(); ctx.fill();
  // cockpit glass with pilot silhouettes + cabin windows + sliding door
  ctx.fillStyle = '#16283e';
  ctx.beginPath();
  ctx.moveTo(s * 0.34, -s * 0.44); ctx.quadraticCurveTo(s * 0.78, -s * 0.34, s * 0.9, -s * 0.04);
  ctx.lineTo(s * 0.36, -s * 0.02); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(140,200,240,0.4)';
  ctx.beginPath();
  ctx.moveTo(s * 0.44, -s * 0.4); ctx.lineTo(s * 0.66, -s * 0.34); ctx.lineTo(s * 0.5, -s * 0.06); ctx.lineTo(s * 0.38, -s * 0.06);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#0e1a2a';
  ctx.beginPath(); ctx.arc(s * 0.56, -s * 0.18, s * 0.09, 0, 6.29); ctx.fill();   // pilot helmet
  ctx.fillStyle = '#1c324e';
  for (let i = 0; i < 3; i++) ctx.fillRect(-s * 0.34 + i * s * 0.24, -s * 0.34, s * 0.17, s * 0.24);
  ctx.strokeStyle = 'rgba(70,90,115,0.9)'; ctx.lineWidth = 2;
  ctx.strokeRect(-s * 0.44, -s * 0.4, s * 0.62, s * 0.72);                        // cabin door
  ctx.fillStyle = '#d23c31';
  ctx.font = 'bold ' + Math.round(s * 0.2) + 'px Arial';
  ctx.fillText('✚', -s * 0.13, s * 0.22);
  // engine deck, exhausts, winch arm over the door
  ctx.fillStyle = '#8fa2b8';
  ctx.fillRect(-s * 0.42, -s * 0.58, s * 0.72, s * 0.2);
  ctx.fillStyle = '#3a4757';
  ctx.fillRect(-s * 0.5, -s * 0.52, s * 0.14, s * 0.1);
  ctx.strokeStyle = '#e8c85a'; ctx.lineWidth = Math.max(2.5, s * 0.045);
  ctx.beginPath(); ctx.moveTo(s * 0.1, -s * 0.42); ctx.lineTo(s * 0.34, -s * 0.3); ctx.lineTo(s * 0.34, -s * 0.08); ctx.stroke();
  // skids
  ctx.strokeStyle = '#dfe7f0'; ctx.lineWidth = Math.max(2.5, s * 0.05); ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-s * 0.42, s * 0.42); ctx.lineTo(-s * 0.3, s * 0.72);
  ctx.moveTo(s * 0.5, s * 0.42); ctx.lineTo(s * 0.58, s * 0.72);
  ctx.moveTo(-s * 0.55, s * 0.74); ctx.lineTo(s * 0.85, s * 0.74);
  ctx.quadraticCurveTo(s * 1.0, s * 0.72, s * 1.02, s * 0.58);
  ctx.stroke();
  // nav lights + anti-collision strobe
  ctx.fillStyle = '#ff5252'; ctx.beginPath(); ctx.arc(-s * 1.58, -s * 0.6, 3.4, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#52ff8a'; ctx.beginPath(); ctx.arc(s * 0.96, s * 0.1, 3.4, 0, 6.29); ctx.fill();
  if (Math.floor(game.t * 1.6) % 2 === 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath(); ctx.arc(-s * 0.05, -s * 0.66, 4.2, 0, 6.29); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath(); ctx.arc(-s * 0.05, -s * 0.66, 15, 0, 6.29); ctx.fill();
  }
  // main rotor: translucent disc + two blades sweeping
  ctx.save();
  ctx.translate(s * 0.02, -s * 0.62);
  ctx.rotate(-heli.roll * 0.4);
  ctx.fillStyle = 'rgba(200,218,238,0.13)';
  ctx.beginPath(); ctx.ellipse(0, 0, s * 1.95, s * 0.3, 0, 0, 6.29); ctx.fill();
  ctx.strokeStyle = 'rgba(225,238,252,0.4)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(0, 0, s * 1.95, s * 0.3, 0, 0, 6.29); ctx.stroke();
  const ba = game.t * 34;
  ctx.strokeStyle = 'rgba(28,38,52,0.92)'; ctx.lineWidth = Math.max(3, s * 0.07);
  for (let i = 0; i < 2; i++) {
    const a = ba + i * Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * -s * 1.9, Math.sin(a) * -s * 0.29);
    ctx.lineTo(Math.cos(a) * s * 1.9, Math.sin(a) * s * 0.29);
    ctx.stroke();
  }
  ctx.fillStyle = '#2c3949';
  ctx.beginPath(); ctx.arc(0, 0, s * 0.11, 0, 6.29); ctx.fill();
  ctx.restore();
  ctx.restore();
  // rotor downwash ripples when low over water/roof
  const agl = heli.y - surfaceAt(heli.x, heli.z);
  if (agl < 34 && game.camera === 'chase') {
    const gp = proj(heli.x, surfaceAt(heli.x, heli.z) + 0.4, heli.z);
    if (gp) {
      for (let i = 0; i < 3; i++) {
        const rr2 = ((game.t * 26 + i * 22) % 66) * clamp(900 / gp.z, 0.4, 2.4);
        ctx.strokeStyle = 'rgba(210,230,250,' + (0.3 - i * 0.09) + ')'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(gp.x, gp.y, rr2 * 1.7, rr2 * 0.5, 0, 0, 6.29); ctx.stroke();
      }
    }
  }
}

// ---------- rain ----------
const rainDrops = [];
for (let i = 0; i < 240; i++) rainDrops.push({ x: Math.random() * W, y: Math.random() * H, l: 9 + Math.random() * 15, v: 620 + Math.random() * 420 });
function drawRain(dt) {
  const slant = -90 - game.gust * 70 - heli.vx * 2;
  ctx.strokeStyle = 'rgba(175,205,240,0.34)'; ctx.lineWidth = 1.3; ctx.lineCap = 'round';
  ctx.beginPath();
  for (const d of rainDrops) {
    d.y += d.v * dt; d.x += slant * dt;
    if (d.y > H) { d.y = -20; d.x = Math.random() * (W + 200); }
    if (d.x < -30) d.x += W + 60;
    ctx.moveTo(d.x, d.y);
    ctx.lineTo(d.x + slant * 0.022, d.y + d.l);
  }
  ctx.stroke();
}

// ---------- HUD ----------
function panel(x, y, w, h, alpha) {
  ctx.fillStyle = 'rgba(6,14,26,' + (alpha || 0.78) + ')';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill();
  ctx.strokeStyle = 'rgba(120,170,220,0.4)'; ctx.lineWidth = 1.2; ctx.stroke();
}
function drawHUD() {
  const spd = Math.hypot(heli.vx, heli.vz);
  const agl = heli.y - surfaceAt(heli.x, heli.z);
  // top-left flight data
  panel(16, 14, 308, 118);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#8fd0ff'; ctx.font = 'bold 13px Arial';
  ctx.fillText('NIGHT RESCUE ROTOR · RESCUE 1', 30, 36);
  ctx.font = 'bold 22px "Courier New", monospace'; ctx.fillStyle = '#eaf6ff';
  ctx.fillText('ALT ' + String(Math.max(0, Math.round(agl))).padStart(3, '0') + ' m', 30, 68);
  ctx.fillText('SPD ' + String(Math.round(spd * 3.6)).padStart(3, '0') + ' km/h', 30, 98);
  ctx.font = 'bold 17px "Courier New", monospace'; ctx.fillStyle = '#ffd98a';
  ctx.fillText('HDG ' + String(headingDeg()).padStart(3, '0') + '°', 208, 68);
  ctx.fillStyle = heli.vy < -3.6 ? '#ff9a7a' : '#9fe8b0';
  ctx.fillText('VSI ' + (heli.vy >= 0 ? '+' : '') + heli.vy.toFixed(1), 208, 98);
  // collective + fuel bars
  panel(16, 140, 308, 58);
  ctx.font = 'bold 12px Arial'; ctx.fillStyle = '#8fd0ff';
  ctx.fillText('COLLECTIVE', 30, 160); ctx.fillText('FUEL', 30, 186);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(118, 150, 188, 10); ctx.fillRect(118, 176, 188, 10);
  ctx.fillStyle = '#ffd98a'; ctx.fillRect(118, 150, 188 * heli.collective, 10);
  ctx.fillStyle = heli.fuel < 18 ? '#ff7a5e' : '#7dd87d'; ctx.fillRect(118, 176, 188 * heli.fuel / 100, 10);
  ctx.strokeStyle = '#eaf6ff'; ctx.lineWidth = 1.6;
  const hx = 118 + 188 * HOVER_COLL;
  ctx.beginPath(); ctx.moveTo(hx, 147); ctx.lineTo(hx, 163); ctx.stroke();
  ctx.fillStyle = '#cfe8ff'; ctx.font = '10px Arial'; ctx.fillText('hover', hx - 13, 146);

  // objective banner top-centre
  const site = activeSite();
  let obj, sub;
  if (game.aboard) { obj = '✚ DELIVER TO ST. MARA HELIPAD'; sub = 'Land gently on the green H — refuel while you are there'; }
  else if (site) { obj = 'RESCUE ' + (game.siteIdx + 1) + '/6 — ' + site.name.toUpperCase(); sub = 'Hover 12–50 m over the flare, slow below 32 km/h, hold SPACE to winch'; }
  else { obj = 'ALL SURVIVORS SAFE'; sub = ''; }
  ctx.font = 'bold 19px Arial';
  const ow = Math.max(ctx.measureText(obj).width, 420) + 44;
  panel(W / 2 - ow / 2, 14, ow, 58, 0.82);
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffd98a';
  ctx.fillText(obj, W / 2, 40);
  ctx.font = '13px Arial'; ctx.fillStyle = '#cfe8ff';
  ctx.fillText(sub, W / 2, 61);

  // score + rescued pips top-right, above the radar
  panel(W - 216, 14, 200, 52);
  ctx.textAlign = 'right'; ctx.fillStyle = '#eaf6ff'; ctx.font = 'bold 21px "Courier New", monospace';
  ctx.fillText('SCORE ' + game.score, W - 32, 40);
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = i < game.rescued ? '#7dffb0' : (game.aboard && i === game.rescued ? '#ffd98a' : 'rgba(255,255,255,0.22)');
    ctx.beginPath(); ctx.arc(W - 178 + i * 26, 55, 7, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#06240f'; ctx.font = 'bold 10px Arial'; ctx.textAlign = 'center';
    ctx.fillText('✚', W - 178 + i * 26, 59);
  }
  drawRadar(W - 216, 76, 200, 158);

  // wind + winch state, bottom-left
  panel(16, H - 92, 292, 78);
  ctx.textAlign = 'left'; ctx.font = 'bold 14px Arial'; ctx.fillStyle = '#8fd0ff';
  const gustTxt = game.gust > 0.45 ? 'GUSTING' : game.gust < -0.45 ? 'lulling' : 'steady';
  ctx.fillText('WIND ' + Math.round(game.windSpd * 3.6) + ' km/h ' + gustTxt + '  ·  ' + fmtTime(game.elapsed), 30, H - 66);
  const w = game.winch;
  ctx.fillStyle = '#ffd98a'; ctx.font = 'bold 15px Arial';
  let winchTxt = 'WINCH: ready';
  if (w.state === 'lower') winchTxt = 'WINCH: lowering hook ' + Math.round(w.prog * 100) + '%';
  if (w.state === 'raise') winchTxt = 'WINCH: survivor coming up ' + Math.round(w.prog * 100) + '%';
  if (w.state === 'paused') winchTxt = 'WINCH: PAUSED — return over the flare';
  if (game.aboard) winchTxt = 'SURVIVOR ABOARD ✚';
  ctx.fillText(winchTxt, 30, H - 42);
  if (w.state === 'lower' || w.state === 'raise') {
    ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(30, H - 34, 264, 8);
    ctx.fillStyle = '#ffd98a'; ctx.fillRect(30, H - 34, 264 * w.prog, 8);
  }

  // controls footer
  ctx.textAlign = 'center'; ctx.font = '13px Arial'; ctx.fillStyle = 'rgba(207,232,255,0.85)';
  ctx.fillText('WASD cyclic · Q/E pedals · SHIFT/CTRL collective · SPACE winch · C camera · L spotlight · mouse steers, wheel = collective', W / 2, H - 14);

  // message feed
  ctx.textAlign = 'left';
  game.messages.forEach((m, i) => {
    const age = game.t - m.at;
    if (age > 7) return;
    ctx.globalAlpha = clamp(1 - (age - 5.5) / 1.5, 0, 1);
    ctx.font = 'bold 16px Arial';
    const tw = ctx.measureText(m.text).width + 24;
    ctx.fillStyle = 'rgba(6,14,26,0.8)';
    ctx.beginPath(); ctx.roundRect(16, 212 + i * 34, tw, 28, 7); ctx.fill();
    ctx.fillStyle = m.col; ctx.fillText(m.text, 28, 231 + i * 34);
    ctx.globalAlpha = 1;
  });

  // warnings
  if (game.vrs > 0.3) {
    ctx.textAlign = 'center';
    ctx.fillStyle = Math.floor(game.t * 3) % 2 ? 'rgba(160,20,10,0.88)' : 'rgba(90,10,6,0.88)';
    ctx.beginPath(); ctx.roundRect(W / 2 - 330, 88, 660, 44, 10); ctx.fill();
    ctx.fillStyle = '#ffe2d8'; ctx.font = 'bold 21px Arial';
    ctx.fillText('⚠ VORTEX RING STATE — push cyclic forward, fly out of your downwash!', W / 2, 117);
  } else if (agl < 9 && heli.vy < -2.4 && !heli.onGround) {
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffb08a'; ctx.font = 'bold 19px Arial';
    ctx.fillText('SINK RATE — cushion with collective', W / 2, 112);
  }
  if (game.flash > 0) { ctx.fillStyle = 'rgba(255,120,80,' + game.flash * 0.35 + ')'; ctx.fillRect(0, 0, W, H); game.flash = Math.max(0, game.flash - 0.02); }
}
function fmtTime(s) {
  const m = Math.floor(s / 60), ss = Math.floor(s % 60);
  return m + ':' + String(ss).padStart(2, '0');
}

function drawRadar(x, y, w, h) {
  panel(x, y, w, h, 0.82);
  const cx = x + w / 2, cy = y + h / 2 + 6, scale = 0.062;
  const toMap = (wx, wz) => [cx + (wx - heli.x) * scale, cy + (wz - heli.z) * scale];
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x + 4, y + 4, w - 8, h - 8, 8); ctx.clip();
  ctx.fillStyle = '#0d1a2c'; ctx.fillRect(x, y, w, h);
  const [shoreX] = toMap(SHORE_X, heli.z);
  ctx.fillStyle = '#0a2c44'; ctx.fillRect(shoreX, y, x + w - shoreX, h);
  ctx.strokeStyle = 'rgba(120,170,220,0.25)'; ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.arc(cx, cy, i * 26, 0, 6.29); ctx.stroke(); }
  ctx.fillStyle = '#8fd0ff'; ctx.font = 'bold 11px Arial'; ctx.textAlign = 'center';
  ctx.fillText('N', cx, y + 16);
  const [hx, hy] = toMap(HOSPITAL.x, HOSPITAL.z);
  ctx.fillStyle = '#7dffb0'; ctx.font = 'bold 14px Arial'; ctx.fillText('✚', hx, hy + 5);
  SITES.forEach((s, i) => {
    if (i < game.siteIdx) return;
    const [sx, sy] = toMap(s.x, s.z);
    const active = i === game.siteIdx && !game.aboard;
    ctx.fillStyle = active ? (Math.floor(game.t * 3) % 2 ? '#ffb03a' : '#ff8a3a') : 'rgba(255,176,58,0.45)';
    ctx.beginPath(); ctx.arc(clamp(sx, x + 10, x + w - 10), clamp(sy, y + 10, y + h - 10), active ? 6 : 4, 0, 6.29); ctx.fill();
  });
  // own ship: triangle along heading
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(Math.atan2(Math.sin(heli.heading), -Math.cos(heli.heading)));
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(6, 8); ctx.lineTo(-6, 8); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.restore();
}

// ---------- cockpit view: panel, gauges, glareshield ----------
function gauge(cx, cy, r, label, drawNeedle) {
  ctx.fillStyle = '#0b1524';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.29); ctx.fill();
  ctx.strokeStyle = 'rgba(160,200,240,0.75)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#9fc6ea'; ctx.font = 'bold ' + Math.round(r * 0.24) + 'px Arial'; ctx.textAlign = 'center';
  ctx.fillText(label, cx, cy + r * 0.62);
  drawNeedle(cx, cy, r);
}
function needle(cx, cy, r, ang, col) {
  ctx.strokeStyle = col || '#ffd98a'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.sin(ang) * r * 0.78, cy - Math.cos(ang) * r * 0.78); ctx.stroke();
  ctx.fillStyle = '#eaf6ff'; ctx.beginPath(); ctx.arc(cx, cy, 4, 0, 6.29); ctx.fill();
}
function drawCockpit() {
  // windshield pillars + glareshield
  ctx.fillStyle = 'rgba(10,16,26,0.96)';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(150, 0); ctx.lineTo(300, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(W, 0); ctx.lineTo(W - 150, 0); ctx.lineTo(W - 300, H); ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
  ctx.fillRect(0, 0, W, 34);
  // rain on the glass
  ctx.strokeStyle = 'rgba(190,220,250,0.4)'; ctx.lineWidth = 1.6;
  for (let i = 0; i < 34; i++) {
    const gx = 240 + ((i * 211) % 800), gy = 60 + ((i * 137 + Math.floor(game.t * 90)) % 330);
    ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx - 5, gy + 17); ctx.stroke();
  }
  // instrument panel
  const py = H - 196;
  const grad = ctx.createLinearGradient(0, py, 0, H);
  grad.addColorStop(0, '#1a2839'); grad.addColorStop(1, '#0a1220');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(210, H); ctx.lineTo(300, py); ctx.lineTo(W - 300, py); ctx.lineTo(W - 210, H);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(140,185,230,0.5)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#ffd98a'; ctx.font = 'bold 15px Arial'; ctx.textAlign = 'center';
  ctx.fillText('RESCUE 1 · NIGHT / IMC', W / 2, py + 26);

  const agl = heli.y - surfaceAt(heli.x, heli.z);
  const spd = Math.hypot(heli.vx, heli.vz) * 3.6;
  // attitude indicator (live pitch/roll ball)
  gauge(W / 2 - 252, py + 104, 62, 'ATTITUDE', (cx, cy, r) => {
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r - 3, 0, 6.29); ctx.clip();
    ctx.translate(cx, cy); ctx.rotate(heli.roll);
    const off = heli.pitch * r * 1.5;
    ctx.fillStyle = '#2a5a8a'; ctx.fillRect(-r, -r + off, r * 2, r);
    ctx.fillStyle = '#5a4632'; ctx.fillRect(-r, off, r * 2, r);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-r, off); ctx.lineTo(r, off); ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = '#ffd98a'; ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(cx - 30, cy); ctx.lineTo(cx - 9, cy); ctx.lineTo(cx, cy + 7); ctx.lineTo(cx + 9, cy); ctx.lineTo(cx + 30, cy);
    ctx.stroke();
  });
  gauge(W / 2 - 112, py + 104, 56, 'ALT m', (cx, cy, r) => {
    ctx.fillStyle = '#cfe8ff'; ctx.font = '10px Arial';
    for (let i = 0; i < 10; i++) {
      const a = i / 10 * 6.283;
      ctx.fillText(String(i), cx + Math.sin(a) * r * 0.8, cy - Math.cos(a) * r * 0.8 + 3);
    }
    needle(cx, cy, r, (agl % 100) / 100 * 6.283, '#eaf6ff');
    needle(cx, cy, r * 0.6, agl / 1000 * 6.283, '#ffd98a');
  });
  gauge(W / 2 + 18, py + 104, 56, 'VSI m/s', (cx, cy, r) => {
    ctx.fillStyle = '#cfe8ff'; ctx.font = '10px Arial';
    ctx.fillText('+5', cx + r * 0.72, cy - r * 0.5); ctx.fillText('0', cx - r * 0.82, cy + 3); ctx.fillText('-5', cx + r * 0.72, cy + r * 0.62);
    needle(cx, cy, r, -Math.PI / 2 + clamp(heli.vy, -6, 6) / 6 * 2.2, heli.vy < -3.6 ? '#ff7a5e' : '#9fe8b0');
  });
  gauge(W / 2 + 148, py + 104, 56, 'HDG', (cx, cy, r) => {
    ctx.fillStyle = '#cfe8ff'; ctx.font = 'bold 12px Arial';
    const cards = ['N', 'E', 'S', 'W'];
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 - heli.heading;
      ctx.fillText(cards[i], cx + Math.sin(a) * r * 0.78, cy - Math.cos(a) * r * 0.78 + 4);
    }
    ctx.fillStyle = '#ffd98a';
    ctx.beginPath(); ctx.moveTo(cx, cy - r * 0.92); ctx.lineTo(cx - 6, cy - r * 0.72); ctx.lineTo(cx + 6, cy - r * 0.72); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#eaf6ff'; ctx.font = 'bold 17px "Courier New", monospace';
    ctx.fillText(String(headingDeg()).padStart(3, '0') + '°', cx, cy + 6);
  });
  gauge(W / 2 + 268, py + 104, 50, 'FUEL', (cx, cy, r) => {
    needle(cx, cy, r, -2.2 + heli.fuel / 100 * 4.4, heli.fuel < 18 ? '#ff7a5e' : '#7dd87d');
    ctx.fillStyle = '#cfe8ff'; ctx.font = '10px Arial';
    ctx.fillText('E', cx - r * 0.72, cy + r * 0.55); ctx.fillText('F', cx + r * 0.72, cy + r * 0.55);
  });
  // speed tape + collective lever on the left of the panel
  ctx.fillStyle = '#eaf6ff'; ctx.font = 'bold 20px "Courier New", monospace'; ctx.textAlign = 'center';
  ctx.fillText(Math.round(spd) + ' km/h', W / 2 - 372, py + 92);
  ctx.fillStyle = '#9fc6ea'; ctx.font = 'bold 11px Arial';
  ctx.fillText('GND SPEED', W / 2 - 372, py + 112);
  ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fillRect(W / 2 - 392, py + 128, 40, 8);
  ctx.fillStyle = '#8fd0ff'; ctx.fillRect(W / 2 - 392, py + 128, 40 * clamp(spd / 160, 0, 1), 8);
  // cyclic stick between the seats, moving with input
  const sx = W / 2 - 430 + heli.roll * 90, sy = H - 58 - heli.pitch * 46;
  ctx.strokeStyle = '#0c1420'; ctx.lineWidth = 13; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(W / 2 - 430, H - 6); ctx.lineTo(sx, sy); ctx.stroke();
  ctx.fillStyle = '#22344c'; ctx.beginPath(); ctx.arc(sx, sy, 15, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#d23c31'; ctx.beginPath(); ctx.arc(sx + 8, sy - 8, 5, 0, 6.29); ctx.fill();
}

// ---------- title / end screens ----------
function drawTitle() {
  ctx.fillStyle = 'rgba(4,10,20,0.55)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd98a'; ctx.font = 'bold 64px Arial';
  ctx.fillText('NIGHT RESCUE ROTOR', W / 2, 168);
  ctx.fillStyle = '#cfe8ff'; ctx.font = '21px Arial';
  ctx.fillText('A coastal city is flooding under a night storm. Six people are waiting on roofs, decks and a lighthouse.', W / 2, 208);
  ctx.fillText('You are Rescue 1: hover steady in the gusts, winch each survivor up, and deliver them to St. Mara helipad.', W / 2, 238);
  panel(W / 2 - 430, 272, 860, 238, 0.88);
  ctx.textAlign = 'left'; ctx.font = '18px Arial'; ctx.fillStyle = '#eaf6ff';
  const lines = [
    'W / S — cyclic forward & back        A / D — cyclic left & right (or steer with the mouse)',
    'Q / E — tail-rotor pedals: fight the torque that grows as you pull collective',
    'SHIFT / CTRL (or mouse wheel) — collective: the lever that makes a helicopter climb',
    'SPACE — run the winch when hovering slow over the orange flare   ·   C — camera   ·   L — spotlight',
    '',
    'Watch for ground effect cushioning you over roofs, gusts shoving you off station, and',
    'vortex ring state if you descend fast with little forward speed — fly forward to escape it.',
  ];
  lines.forEach((l, i) => ctx.fillText(l, W / 2 - 398, 312 + i * 29));
  ctx.textAlign = 'center';
  const pulse = 0.75 + Math.sin(game.t * 3.4) * 0.25;
  ctx.fillStyle = 'rgba(255,217,138,' + pulse + ')'; ctx.font = 'bold 26px Arial';
  ctx.fillText('CLICK OR PRESS ENTER TO LIFT OFF', W / 2, 572);
  ctx.fillStyle = 'rgba(207,232,255,0.8)'; ctx.font = '15px Arial';
  ctx.fillText('Sound on with M after lift-off · rotor, rain and winch are synthesized live', W / 2, 604);
}
function drawEnd() {
  ctx.fillStyle = 'rgba(4,10,20,0.62)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  if (game.mode === 'done') {
    ctx.fillStyle = '#9fe8b0'; ctx.font = 'bold 56px Arial';
    ctx.fillText('ALL SIX SAFE ✚', W / 2, 210);
    ctx.fillStyle = '#eaf6ff'; ctx.font = '22px Arial';
    ctx.fillText('Every survivor delivered to St. Mara in ' + fmtTime(game.elapsed) + ' with ' + Math.round(heli.fuel) + '% fuel to spare.', W / 2, 258);
  } else {
    ctx.fillStyle = '#ff9a7a'; ctx.font = 'bold 56px Arial';
    ctx.fillText('RESCUE 1 IS DOWN', W / 2, 210);
    ctx.fillStyle = '#eaf6ff'; ctx.font = '22px Arial';
    ctx.fillText('You brought ' + game.rescued + ' of 6 survivors home before the storm won.', W / 2, 258);
  }
  const avg = game.landings.length ? Math.round(game.landings.reduce((a, b) => a + b, 0) / game.landings.length) : 0;
  ctx.font = 'bold 30px "Courier New", monospace'; ctx.fillStyle = '#ffd98a';
  ctx.fillText('SCORE ' + game.score, W / 2, 330);
  ctx.font = '19px Arial'; ctx.fillStyle = '#cfe8ff';
  ctx.fillText('Pad landings: ' + game.landings.length + ' · average gentleness ' + avg + '/100 · flight time ' + fmtTime(game.elapsed), W / 2, 368);
  ctx.fillStyle = '#ffd98a'; ctx.font = 'bold 24px Arial';
  ctx.fillText('PRESS R TO FLY THE NIGHT AGAIN', W / 2, 446);
}

// ---------- synthesized audio (click to enable) ----------
let AC = null, rotorGain = null, rainGain = null, audioOn = false;
function initAudio() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    const master = AC.createGain(); master.gain.value = 0.5; master.connect(AC.destination);
    // rotor: low saw + blade-pass thump LFO through a lowpass
    const osc = AC.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 62;
    const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 340;
    rotorGain = AC.createGain(); rotorGain.gain.value = 0.0;
    const lfo = AC.createOscillator(); lfo.frequency.value = 11.5;
    const lfoGain = AC.createGain(); lfoGain.gain.value = 0.05;
    lfo.connect(lfoGain); lfoGain.connect(rotorGain.gain);
    osc.connect(lp); lp.connect(rotorGain); rotorGain.connect(master);
    osc.start(); lfo.start();
    // rain: filtered noise
    const len = AC.sampleRate * 2;
    const buf = AC.createBuffer(1, len, AC.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const noise = AC.createBufferSource(); noise.buffer = buf; noise.loop = true;
    const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1600; bp.Q.value = 0.4;
    rainGain = AC.createGain(); rainGain.gain.value = 0.0;
    noise.connect(bp); bp.connect(rainGain); rainGain.connect(master);
    noise.start();
    audioOn = true;
  } catch (e) { /* audio is optional */ }
}
function toggleAudio() {
  initAudio();
  audioOn = !audioOn;
  say(audioOn ? 'Sound on' : 'Sound off');
}
function beep(freq, dur) {
  if (!AC || !audioOn) return;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0.12, AC.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + dur);
  o.connect(g); g.connect(AC.destination);
  o.start(); o.stop(AC.currentTime + dur);
}
function stepAudio() {
  if (!AC) return;
  const target = audioOn && game.mode === 'fly' ? 0.10 + heli.collective * 0.10 : 0;
  rotorGain.gain.setTargetAtTime(target, AC.currentTime, 0.2);
  rainGain.gain.setTargetAtTime(audioOn && game.mode === 'fly' ? 0.035 : 0, AC.currentTime, 0.4);
}

// ---------- screenshot staging (?shot=1..4 renders the real game in a set scene) ----------
function stageShot(n) {
  game.shot = n; game.mode = 'fly'; game.t = 12.4; game.elapsed = 96 + n * 74;
  if (n === 1) {           // chase over the rainy city, spotlight on, flare ahead
    heli.x = -430; heli.z = -330; heli.y = 118; heli.heading = 2.30;
    heli.vx = 14; heli.vz = -17; heli.vy = 0.4; heli.pitch = 0.2; heli.roll = 0.06;
    heli.collective = 0.58; heli.fuel = 86; game.siteIdx = 0; game.rescued = 0; game.score = 0;
    game.camera = 'chase';
    say('RESCUE 1 airborne. First call: Flooded rooftop, Lantern St', '#ffd98a');
  } else if (n === 2) {    // winching a survivor off the fishing boat
    heli.x = 618; heli.z = -272; heli.y = 30; heli.heading = 0.67;
    heli.vx = 0.6; heli.vz = -0.4; heli.vy = 0.1; heli.pitch = 0.02; heli.roll = -0.05;
    heli.collective = 0.55; heli.fuel = 71; game.siteIdx = 1; game.rescued = 1; game.score = 2480;
    game.winch = { state: 'raise', prog: 0.52, len: 10.5 };
    game.camera = 'chase';
    say('Survivor on the hook — coming up', '#9fe8b0');
  } else if (n === 3) {   // cockpit, turning final for the hospital pad
    heli.x = -430; heli.z = -690; heli.y = 96; heli.heading = -2.30;
    heli.vx = -9; heli.vz = 13; heli.vy = -1.4; heli.pitch = 0.14; heli.roll = -0.16;
    heli.collective = 0.5; heli.fuel = 44; game.siteIdx = 2; game.rescued = 1; game.aboard = true; game.score = 4910;
    game.camera = 'cockpit';
    say('Survivor aboard — mind the torque on climb-out', '#ffd98a');
  } else {                 // short final to the pad, survivor aboard, downwash visible
    heli.x = -492; heli.z = -418; heli.y = 84; heli.heading = -0.90;
    heli.vx = -6; heli.vz = -5; heli.vy = -1.1; heli.pitch = 0.1; heli.roll = 0.08;
    heli.collective = 0.56; heli.fuel = 38; game.siteIdx = 3; game.rescued = 2; game.aboard = true; game.score = 7260;
    game.camera = 'chase';
    say('Touchdown checks: sink under 2 m/s, drift centred on the H', '#cfe8ff');
  }
  cam.x = heli.x - Math.sin(heli.heading) * 46;
  cam.z = heli.z + Math.cos(heli.heading) * 46;
  cam.y = heli.y + 17; cam.yaw = heli.heading;
}

// ---------- frame ----------
function render(dt) {
  drawSky();
  drawGroundAndSea();
  // painter's algorithm: buildings, bridge/harbour, sorted far to near
  const drawables = [];
  for (const b of buildings) {
    const item = drawBuilding(b);
    if (item) drawables.push(item);
  }
  const extras = drawBridgeAndHarbour();
  const all = [];
  for (const it of drawables) {
    for (const f of it.faces) all.push({ depth: f.depth, fn: () => { poly(f.pts, f.col); drawWindows(f, it.b); } });
    all.push({ depth: it.d - 4, fn: () => { poly(it.top.pts, it.top.col); drawRoofKit(it.b); } });
  }
  for (const e of extras) all.push(e);
  all.sort((a, b) => b.depth - a.depth);
  for (const d of all) d.fn();
  drawSpotlight();
  drawSiteMarkers();
  drawWinchCable();
  drawHelicopter();
  if (game.camera === 'cockpit' && game.mode !== 'title') drawCockpit();
  drawRain(dt);
  if (game.mode === 'title') drawTitle();
  else { drawHUD(); if (game.mode === 'done' || game.mode === 'crashed') drawEnd(); }
}

let lastTs = 0;
function frame(ts) {
  const dt = Math.min(0.05, lastTs ? (ts - lastTs) / 1000 : 0.016);
  lastTs = ts;
  if (!game.shot) {
    game.t += dt;
    if (game.mode === 'fly') stepPhysics(dt);
    else if (game.mode === 'title') {
      // slow orbit over the city behind the title
      const a = game.t * 0.045;
      heli.x = -160 + Math.cos(a) * 420; heli.z = -40 + Math.sin(a) * 420;
      heli.y = 150 + Math.sin(game.t * 0.3) * 14;
      heli.heading = -a - 0.4; heli.pitch = 0.16; heli.roll = 0.12;
    }
    updateCamera(dt);
    stepAudio();
  }
  render(game.shot ? 0.016 : dt);
  if (!game.shot) requestAnimationFrame(frame);
}

// boot: title orbit, or a staged screenshot scene
const shotParam = new URLSearchParams(location.search).get('shot');
if (shotParam) {
  stageShot(clamp(parseInt(shotParam, 10) || 1, 1, 4));
  updateCamera(0.016);
  render(0.016);
  // second render settles rain/beam sparkles for the capture
  render(0.016);
} else {
  requestAnimationFrame(frame);
}
