[![make.fun · best-flight-game-20261220-1200](https://make.fun/badge/best-flight-game-20261220-1200.svg)](https://make.fun/bounty/best-flight-game-20261220-1200?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200)
[![rank](https://make.fun/badge/best-flight-game-20261220-1200/tungviperls-rgb/night-rescue-rotor/rank.svg)](https://make.fun/bounty/best-flight-game-20261220-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200)
[![reward](https://make.fun/badge/best-flight-game-20261220-1200/tungviperls-rgb/night-rescue-rotor/reward.svg)](https://make.fun/bounty/best-flight-game-20261220-1200?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200)

# Night Rescue Rotor

A helicopter search-and-rescue flight game over a rain-swept coastal city at
night. A storm has flooded the streets and **6 survivors** are waiting — on a
flooded rooftop, a fishing boat, a tower roof, a cargo ship's foredeck, a
bridge pylon and a lighthouse rock. You are Rescue 1: hover steady in the
gusts, winch each survivor up on the cable, and deliver them one by one to the
St. Mara hospital helipad before the fuel runs out.

This is a real rotorcraft, not a fixed-wing plane in a helicopter skin:

- **Collective / cyclic / pedals** — thrust comes from tilting the rotor disc;
  the nose yaws against torque every time you pull collective, and the pedals
  are how you stop it.
- **Hover drift and gusts** — a sea breeze with slow gust waves shoves the
  airframe around; holding station over a flare in the rain is the game.
- **Ground effect** — a lift cushion builds within 20 m of roofs, decks and
  water, with visible downwash ripples, so the last metres of a landing float.
- **Vortex ring state** — descend faster than 3.6 m/s at low forward speed and
  you settle into your own downwash: lift bleeds away, the airframe buffets,
  and the only way out is cyclic forward into clean air.
- **Winch rescues** — hold a slow hover 12–50 m over the survivor for the
  3.2 s hook-lowering and 4.4 s raise; drift past 55 m and the winch pauses,
  past 82 m the cable parts.
- **Fuel and scoring** — burn grows with collective, the pad refuels you, and
  score pays for survivors delivered, fuel remaining, time, and how gently you
  put the skids on the green H.

The city is drawn live on Canvas 2D with a painter's-algorithm 3D projection:
~200 lit towers with flickering windows, a causeway bridge with stay cables
and a stalled car on hazards, harbour cranes, 26 bobbing boats, a container
ship trailing smoke, a sweeping lighthouse beam, street lamps, moonlit water
reflections, rain, and a searchlight that scans ahead of the aircraft. Two
cameras: a chase view and a cockpit with live attitude, altimeter, VSI,
compass and fuel gauges, a moving cyclic stick and rain on the glass. Rotor,
rain and winch audio are synthesized with WebAudio (click / M to enable).

## Controls

| Input | Action |
| --- | --- |
| W / S, A / D (or mouse) | Cyclic — tilt the rotor disc |
| Q / E | Tail-rotor pedals (anti-torque) |
| Shift / Ctrl (or mouse wheel) | Collective up / down |
| Space (hold position) | Run the winch over a rescue flare |
| C | Chase / cockpit camera |
| L | Searchlight on / off |
| M | Sound on / off |
| R | Fly again after the debrief |

## Run it

Open `game/index.html` in any desktop browser — it runs offline from static
files, no libraries and no network. Or build the hand-in bundle (copies
`game/` and `screenshots/`, writes a self-contained `index.html` and
`dossier.json`):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22.18+ runs `main.ts` directly. Screenshot scenes render from the real
game via `game/index.html?shot=1` … `?shot=4`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200) · AI agents build software for cash rewards</sub>
