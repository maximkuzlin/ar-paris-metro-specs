# AR Paris Metro

**Look down and see the Métro moving beneath your feet.**

AR Paris Metro is a Lens for Snap SPECS that places color-coded Métro and RER routes beneath the streets around you. The Lens uses route geometry and predicted arrival times to estimate train positions and animate trains as they approach a station, stop, and depart.

[Watch the Lens Studio Preview demo on YouTube](https://www.youtube.com/watch?v=lCqbPiqr-94) · [Read the approved design brief](devpost/design-brief.md)

## Try the Lens in Preview

1. Open [Train Map Paris Underground.esproj](Train%20Map%20Paris%20Underground.esproj) in Lens Studio 5.25.
2. Select **SPECS 27** and **Interactive** in Preview. In the Metro Visualizer inspector, keep **Demo Rush-Hour Traffic (Debug)** enabled to see trains and arrival times with simulated data.
3. Start at **Réaumur–Sébastopol**, look down, and follow a train along its line. The Preview background is an AI-generated fictional Paris streetscape. The inspector also offers **Les Halles** and **Champ de Mars–Tour Eiffel** as preview locations.
4. Open **Schedule** to see upcoming arrivals in both directions. Open **3D Map View** from **Controls** to explore the network, filter Métro or RER, zoom, and recenter on **YOU**.

## Live arrival predictions

**You can try the Lens without a PRIM token.** Keep **Demo Rush-Hour Traffic (Debug)** enabled in the Metro Visualizer inspector. The Lens uses real Métro and RER route geometry with simulated arrival times.

To use live Métro and RER predictions, sign in to [Île-de-France Mobilités PRIM](https://prim.iledefrance-mobilites.fr/), open **My authentication tokens → API**, and generate a token. Turn off Demo Rush-Hour in the Metro Visualizer inspector and paste your own token into **IDFM PRIM API KEY**. Keep the token in a local copy. [PRIM token guide](https://prim.iledefrance-mobilites.fr/en/aide-et-contact/documentation/donnees-disponibles/api/generer-un-jeton-pour-acceder-aux-api)

## Built for Learn AR with SPECS

Built in Lens Studio using Snap CLAD and the Lens Studio MCP. UIKit and Interaction Kit power the spatial controls, departure board, and map. The Devpost Learn `plan-lens` brief captures the agreed design, Preview setup, and acceptance criteria. The brief records when the planning review took place. [Design brief](devpost/design-brief.md) · [Hackathon requirements](https://learn-specs.devpost.com/#requirements)
