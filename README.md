# Cloudbase

<!-- Front page image: docs/card.png -->
<!-- Requires: webgl2 -->

A cross-country sailplane task over a valley whose weather is simulated rather than painted: every cloud in the sky is the visible top of a column of rising air, and the game is spending 900 metres of height to get from one column to the next and home again.

**▶ [Play it now](https://thaumapolis.github.io/cloudbase/)** — no install, no network, nothing to build.

*About that link: it is served by GitHub Pages from this repository — the same deploy that builds the [org front page](https://thaumapolis.github.io/) copies the committed `index.html` verbatim, so the link and the artifact are one file. That deploy runs on every push to the front page plus a best-effort scheduled run, so the copy on the wall can lag this repository, usually by hours and occasionally longer. It needs the network to *load*; once loaded the page asks for nothing else. Opening [`index.html`](index.html) from disk behaves identically and needs no network at all.*

![Eight hundred metres over the patchwork: a cloud street along the horizon, two cumuli close enough to fly to, and the vario reading +0.8 m/s](docs/card.png)

Every picture in this README was painted by the file this repository ships. Three of them are frames the test suite compares against (`tests/golden/`); the card above is `node tools/capture-card.mjs`, which opens the same `index.html` at the 2:1 aspect the front page uses.

## The one claim worth checking

**Every cloud base is at 1250 m, and every cloud leans about two kilometres downwind of the lift that built it.**

Cumulus forms where rising air cools to its condensation level, so every cloud still being made has its base at one height — that height is what a sailplane pilot calls cloudbase, and here it is the same number the sky is built with. The exception is visible on purpose: a cloud whose patch has stopped dissolves from the floor upward, so its base climbs away from the line while its crown stays where it was. But the wind up there is not zero: it shears each column over as it rises, so the cloud you can see is not above the lift you can use. Fly to the ground under the *upwind* edge of the cloud, not under the cloud. `tests/sky.test.mjs` asserts all of it — base, source, and the direction and size of the lean — because it is the premise the whole game rests on, and a premise that is merely drawn is not a premise.

![The first frame: the aircraft is in shot beside the words about it, and the bar reads the height the card promises](tests/golden/opening.png)

## Controls

| Control | What it does |
| --- | --- |
| `←` `→` | Roll. Bank to turn; a steep turn is how you stay inside a narrow column. |
| `↑` `↓` | Elevator, which selects a **speed** rather than a direction: back stick for 78 km/h, forward for 180. The height each speed costs is the game. |
| **Drag anywhere** | On a phone or tablet: press and drag. Left and right rolls, up and back pitches. |
| The bar along the top | Height over the ground, speed the wing feels, the variometer, and the day. |
| The panel on the right | Which way to turn for the next turnpoint, how far it is, and whether the height you have will reach it. |

Fly at about 100 km/h between the clouds and slow to 80 when the variometer goes amber. The faster you fly, the less time you spend in sink — and the more height it costs per metre of ground.

## What is simulated, and what the numbers come from

- **Convection.** The ground is heated by a sun at a fixed afternoon angle, warm air comes off it in parcels, and the parcels rise, cool at the dry adiabatic lapse rate, widen, and slow as they entrain the air around them. Where a parcel reaches the condensation level it becomes a cloud; above that level condensation returns heat, so the cloud goes on climbing toward the inversion. A cloud's **width is its column's width at the height the cloud has got to** — `300 + 220·q` metres at the ground, spread by 200 m of entrainment per kilometre of climb, so 590-740 m of radius by the cloudbase — with one bound on it, because a pile wider than 2.8 times its depth is the stratus sheet this sky draws along the horizon and calls haze. Measured over a three-hour afternoon: 88 heat sources, 13-23 of them holding a cloud at any one moment, a median fed cloud 120-700 m deep and 0.3-1.8 km across. When a patch lets go the cloud does not deflate where it was born: the air under it has stopped rising, so the floor evaporates first — base climbing, crown held, opacity going — which is how a real sky dissolves from the bottom ([Barrett et al. 2022](https://doi.org/10.5194/acp-22-12241-2022)). `tests/sky.test.mjs` holds both halves of that: nothing still more than a third opaque is more than 4.5 times as wide as it is deep, and a dead cloud's base is above the level rather than parked on it.
- **The sky is already up in the air at the first frame.** `Sky.mature()` sets the day going mid-afternoon, and it seeds the *clouds* as well as the columns: at the instant the opening card is up this afternoon has 51 clouds in it, the nearest 4.3 km away and dead ahead, with nine inside the 90° the camera can see. It used to seed only the columns, so the first frame of the game — the one every stranger sees, under the words that tell them what the game is — was a clear blue sky, because clouds were otherwise born on the first simulation step.
- **Wind shear.** The wind at cloudbase is not the wind at the ground, which is why the cloud and the lift separate — the effect above.
- **Ridge lift.** The rising of the ground dotted into the wind. Climb the windward flank and the air is with you; cross the crest and it is against you. The panel on the right points at the turnpoint; the sky tells you where the air is moving.
- **The air arriving at a column.** A shaft lifting 3 m/s through its own 1.2 km cross-section has to have air arriving from somewhere, and it arrives from a circle several times wider than the core: shallow, convergent, peaking about two column-radii out and gone before 3.5. Measured along a line the sky was never asked about — twelve kilometres of open ground north-west of the field — the median offset to air that reaches +0.05 m/s is **0.5 km**, to +0.3 m/s **1.5 km**, to +1.0 m/s **2.3 km**: a gradient rather than a wall, and `tests/sky.test.mjs` fails if the hint ever drifts past 1 km, because a variometer that reads the same 10 km from working air as 2 km from it leaves a pilot with nothing to steer on. The cores themselves are untouched: this buys information, not lift. The line is deliberately not a task leg, because a task is now set on the heat sites and measuring the gradient along one would prove nothing about the air between them.
- **A glide polar.** `sink(v, n)` is a real curve with a minimum: 78 km/h sinks more slowly than 103, and much more per metre travelled. Best glide and the MacCready cruise speed come out of that curve rather than being typed in, and `tests/flight.test.mjs` pins both the shape of the curve and the speeds the onboarding card quotes to the model that flies.
- **The glide computer.** The right-hand panel's second line is the height the leg costs, at the speed the MacCready solution says to fly, over the height you have. Positive height in hand says `to spare` in cream; a debt says `short by` in salmon, and the only answer to a debt is lift.

Three tasks of increasing ambition — one hop and back, a valley crossing, a long triangle — each on a fresh sky, and the score is the distance you completed and the time it took. The turnpoints are not typed in: each day is set on the strongest heat sources its own afternoon has chosen, a leg is only accepted when lift lies along it and the way home is already paid for, and a mark is called moor or meadows by the heightmap the physics actually flies over. Land out and the day is over; that is what happens in the sport too.

## What to look for

1. **Line up the cloud bases.** Pan across the sky and you will find every flat base at the same height. That is not a texture being repeated; it is one condensation level, and it is the number your height-to-fly decision turns on. A base sitting *above* the line is a cloud whose patch has stopped, dissolving from the floor up — it will not be there by the time you get to it.
2. **Find lift where there is no cloud.** Follow the ridge on the side the wind is coming from and the variometer holds above zero in clear air: that is the ground pushing the air up, and it has nothing to do with condensation. Cross the crest and the same instrument goes blue. `tests/sky.test.mjs` asserts both signs.
3. **Fly up to one cloud.** A cumulus is a solid, not a sprite: come in from five kilometres and the same bumps that made its outline at arm's length are still there at five hundred metres, and the floor you are about to fly under sags where the air beneath it is still rising. It is the cheapest way to tell that the sky is being built rather than pasted.
4. **Cruise toward a cloud and watch the variometer stir.** Two or three kilometres out it is still blue; inside about a kilometre it comes up to a tenth or so of a metre per second before any core is found. That is the air arriving, and it is the same instrument that finds the core — the sky tells you something before it gives you anything.
5. **Watch the right-hand panel change sign.** Fly toward the second turnpoint with the stick centred and the number falls. Find a column, circle in it, and watch it climb back — then leave at the speed the panel's own arithmetic says is worth it.
6. **Look up.** Above the cumulus there is a veil of ice crystal, and it is laid out along the day's wind -- the streaks *are* the wind, drawn at eight kilometres. On a thin afternoon it is the quickest way to see which way the air is moving before you commit to a leg, and on a heavy one it is the reason the thermals are a foot lower than the forecast said.

![A steep turn: the horizon tilts, the whole wing stays in shot, and the ground is a working landscape rather than a painted one](tests/golden/turn.png)

## Honest limits

- **The terrain is procedural, not surveyed.** The valley, the ridge, the river and the field boundaries are generated from a seed. The patchwork has parish-scale size variation, bent boundaries, hedgerows that cast and thicken into hawthorns every thirty-odd metres, lanes along a third of the parish edges, and fields with a second crop through part of themselves, because a painted square is what a landscape of ten thousand separate decisions never looks like — but it is not a map of anywhere.
- **A cumulus is a shape, not a scattering calculation.** Each one is drawn as a single closed solid — a dome on a sagging floor, 40 turns by 18 rings — and one noise field per cloud breaks its silhouette, its crown into turrets of different heights, the sag of its base, and the texture on its skin. The skin texture is that same field asked per fragment in the cloud's own metres, so a bump is about 90 m wherever it is and it tilts the surface normal rather than merely darkening the colour; a cloud would otherwise come out the colour of concrete, because a bump the light does not break over is a smudge. What is *not* modelled: light does not travel through the pile, so a thick cloud is dark because the shader says thick clouds are dark, and not because four hundred metres of water droplet took the sunlight on the way in. The cirrus veil above is sampled along the day's own wind and drifts with it, but nothing in the model decides how much of there is. Everything below them — base height, depth, width, lean, brightness, and the shadow each one puts on the ground two kilometres downwind — follows the convection.
- **The horizon is a convergence, not a coastline.** The ground is drawn out to a 51 km ring and the shaders fade it to the colour of the airmass in that direction, which is the same function the sky uses below its own line — one definition, shared, because the two are one thing. Past the ring the ground is simply the map's own edge extended, a kilometre of atmosphere away, and everything nearer than it is the terrain the physics flies over.
- **The aircraft is a point with a polar.** Pitch and bank are simulated with rates and load factor so that a turn costs what a turn costs, but there is no wing flex, no slipstream, no ground effect and no inertia in the controls beyond the rates that are modelled.
- **The convection is a column model.** Thermals are discrete parcels with an explicit entrainment rate and a convergent approach, not a turbulence field. Between the plume and its inflow the air is uniform subsidence at -0.22 m/s: real air is gustier than that, with shear and cloudbase wave and the drift of a boundary layer, and none of it is here. What the model gives you is the *pattern* — where the sky is working, and how far out that is detectable — rather than the texture of the air itself.
- **Nobody has flown a whole three-day sweep from the cockpit.** A scripted pilot was tried while the turnpoints were typed coordinates: reading only the HUD — altimeter, speed, variometer, the arrow, the glide computer — it reached the first turnpoint and landed well short of home, throwing height away in turns a person would not hold. That script does not ship, and it has not been re-flown since the task began setting itself on the working sky, so the honest claim here is the one that is measured: the day is tight, and the lift is real and findable (+2.2 m/s cores under cloud, ridge lift in clear air).
- **One wind, one sun, no forecast.** The day is fixed when it is generated. There is no front moving through, no overdevelopment to grey sky, and no evening collapse of the thermal cycle. The high veil is drawn from the wind at the aircraft rather than a wind of its own up there: the shear profile this model carries stops at the inversion, so cirrus and cloudbase cannot disagree about direction, and in the real atmosphere they regularly do.
- **Landing is a verdict, not a circuit.** You put it down where the model decides you have arrived; there is no approach, no short field to judge, and no wire to grapple.
- **Nothing is stored.** No accounts, no personal bests, no leaderboard. Reload and the day is new.
- **It needs WebGL2.** Everything else — the convection, the polar, the MacCready solution — is plain JavaScript, but the terrain, the sky and the aircraft are drawn in a WebGL2 shader pipeline. A browser without it says so in as many words, on the first screen, rather than showing a black rectangle: *"This browser cannot draw it. WebGL2 is not available in this browser."*

## Build, run, test

Everything is pinned by `flake.lock`. Open `index.html` in any browser to play it — it is the built file, committed so that a preview pane or a Pages URL needs no toolchain at all.

```sh
# all commands run inside the pinned toolchain
nix develop

node tools/build.mjs              # src/ -> index.html (~92 KB, no network, no bundler daemons)
bash tools/check.sh               # index.html is the current build of src/, plus behaviour tests
bash tools/check.sh --browser     # ...and the six golden frames, painted and compared
```

`check.sh` is the whole acceptance pass, and the same file runs on CI, so "green here" and "green there" cannot come to mean different things. It has no skip paths: a missing `node`, a missing Playwright, an empty `tests/golden/` or a stale `index.html` are all red, because a check that silently ran nothing is how a green badge comes to mean nothing.

Two tools are worth knowing about:

- `node tools/framefit.mjs` projects the aircraft's own wingtips through the renderer's own matrices — including the field of view `framing()` picks for that shape — for eight viewport shapes, and prints where they land in the picture. The rig is solved from the shape of the viewport rather than chosen: a phone held upright is not allowed the 30° horizontal sweep a fixed 60° vertical field gives it, so the field opens until the sweep reaches 33°, and the eye rides higher in proportion so the ship and the horizon land in the same place in the picture on every screen (0.011 of a frame height across all eight).
- `UPDATE_GOLDEN=1 node tools/capture.mjs` re-records the six frames. Look at every new or changed baseline before accepting it: a golden that recorded a regression has only made it official.
- `node tools/capture-card.mjs` repaints `docs/card.png`, the picture the organisation's front page shows for this project. It poses the game at 2:1 -- the aspect the wall crops to -- and refuses to write a frame whose wingtip has left the screen or whose sky has fewer than two clouds in it. Re-run it after anything that changes the sky or the ground, and `CARD_SECONDS=` / `CARD_STICK=` let you look for a better moment.
