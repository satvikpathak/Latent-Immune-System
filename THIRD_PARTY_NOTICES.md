# Third-party notices

The demonstration page (`web/`) uses or adapts the following work.

## Adapted code

- **React Bits** (https://reactbits.dev, https://github.com/DavidHDev/react-bits), Copyright (c) David Haz,
  MIT + Commons Clause License Condition v1.0. The effects in `web/story.js` are plain-JavaScript
  adaptations of the React Bits components DecryptedText, ScrollReveal, SpotlightCard and CountUp, used
  as part of this website as the licence permits. They are not offered for sale, sublicensing or
  redistribution on their own. Licence: https://github.com/DavidHDev/react-bits/blob/main/LICENSE.md
- **Spider cursor** (`web/spider-cursor.js`): port of the 21st.dev "spider cursor" community component,
  after the CodePen "spiders" by strangerintheq, MIT. Full notice in the file header. On this site the
  layer covers the whole viewport and, over the landing field, the legs hold the field's particles and the
  spiders hunt the clusters flagged unsafe (changes listed in the file header).
- **Landing field** (`web/hero-field.js`): a GPU point field with a pointer push, technique after the React
  Bits components Particles and Dot Grid (MIT + Commons Clause, as above). Written from scratch in raw
  WebGL 1; no React Bits code is copied. The positions are the model's real layer-13 activations from
  `web/data/results.json`.
- **Direction-aware cube cards** (`web/cube-cards.js`): technique after Noel Delgado's "Direction Aware 3D
  Cube Animation" CodePen, MIT. Notice in the file header.
- The cursor swarm in `web/story.js` (three cursors that rubber-band select the result cards) is written
  for this page.

## Fonts (self-hosted in `web/fonts/`, SIL Open Font License 1.1; licence files alongside)

- Instrument Serif, Copyright 2022 The Instrument Serif Project Authors.
- Geist and Geist Mono, Copyright 2024 The Geist Project Authors.

## Libraries loaded from public CDNs

- Chart.js 4.4.1 (MIT), cdnjs.
- GSAP 3.12.5 and Draggable (GreenSock standard "no charge" licence), cdnjs.
- Pyodide 0.26.4 (MPL 2.0), jsDelivr, loaded only when the detector runs in the browser.
