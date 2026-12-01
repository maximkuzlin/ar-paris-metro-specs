---
status: approved
---

# Design brief: AR Paris Metro

## The one spatial moment
For someone in Paris, the Lens immediately reveals the Métro beneath their feet. Looking down, they see trains moving along the underground lines and can understand the network around them at a glance, without first reading arrival numbers. The train positions are estimates based on arrival predictions.

## Why it belongs on glasses
- Uses: draws the network in the world and leaves the wearer's hands free to look around.
- Routes and moving trains appear around the wearer's location and heading, so someone in Paris can understand where trains are estimated to be by looking at the city around them.

## Product or overlay
- Type: overlay on the real transit network.
- What the real version senses: the wearer's GPS position and heading, plus transit arrival predictions.
- Stand-in for the preview: selectable locations at Réaumur–Sébastopol, Les Halles, and Champ de Mars–Tour Eiffel. Demo Rush-Hour uses simulated arrival predictions. An AI-generated fictional 360° Paris streetscape provides the optional Preview background at the first location.

## Where things live
- The wearer looks at the street and down toward the underground lines.
- Routes and multi-car trains follow geographic paths at an underground height. Color identifies each line.
- Nearby station signs sit above their stations at street level. Signs use readable, consistent apparent size and appear according to the configured proximity distance.
- Schedule and Controls are world-space panels that follow the wearer's view smoothly. Their expanded sizes are approximately 47.5 × 38 cm and 23.5 × 37.2 cm respectively, at about 155 cm from the camera.
- 3D Map opens in front of the wearer with a location marker and controls. The current window is 60 × 42 cm at about 145 cm from the camera.

## Hands and input
- Pinch Controls to open or collapse it and choose All, Métro, or RER.
- Pinch Schedule to expand or collapse it, and drag to scroll nearby stations.
- Pinch 3D Map View to open the map. Use its filters, zoom, drag, recenter, and close controls.
- Targets are big and highlight when aimed at.
- Voice and fallback: none requested.

## When things show
- Routes and moving trains are shown for the active network filter.
- Nearby station signs appear as the wearer approaches and update with location.
- Schedule is collapsed by default and expands when selected.
- Controls and Schedule follow the view. The map opens on demand and can be closed.
- The panorama is available at the first debug location and hidden at the other locations.
- If something needs attention out of view: none specified.

## Done criteria
Each one can be checked in Lens Studio's preview.
1. Select the Réaumur–Sébastopol debug position, enable the panorama, and look down to see the line 3 and 4 network and moving trains.
2. Open Schedule and scroll through nearby stations, line numbers, destinations, and two predicted arrival times per direction where available.
3. Turn the preview camera and see Controls and Schedule follow. Switch the network filter and observe the displayed lines change.
4. Open 3D Map, find YOU, pan or zoom, select RER, recenter, and close the map.
5. Switch to Les Halles or Champ de Mars–Tour Eiffel and see the network update at the selected location with the first location's panorama hidden.
6. Enable Demo Rush-Hour and observe a train approach, stop, and depart using simulated forecasts.

## Out of scope
- Bus visualization is a possible future expansion.
- Exact train locations are not provided by the arrival forecast interface. Train positions are estimated.

## Risks and open questions
- GPS, heading accuracy, geographic alignment, readability, additive-display contrast, and comfort need testing on actual SPECS.
- Live API responses depend on connectivity and service availability. Demo Rush-Hour supplies the preview fallback.
- Train motion is inferred from arrival predictions. Demo overlap handling can suppress a competing visual train.
- The Devpost Learn plan-lens review documented the project’s design decisions after development began.


## Preview verification

- The project compiled in Lens Studio and started in the SPECS 27 Interactive Preview without errors in the startup log.
- The Preview contained active Réaumur–Sébastopol markers and train cars. The Schedule opened and exposed its scroll control, then collapsed. The 3D Map opened, accepted the RER filter, and closed. The network filter was restored to All.
- Verification used Lens Studio Preview. LEAF discovered no scenarios for this project. The full acceptance checklist and behavior on physical SPECS remain unverified.
