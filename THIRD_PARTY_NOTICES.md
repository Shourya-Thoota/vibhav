# Third-party notices

Notices for data and assets that ship with VibhavGPT but are not VibhavGPT's own. (The licences of the two supplied homepage
components are kept next to them, in `frontend/src/components/ui/LICENSES.md`.)

## Place data: GeoNames

`src/location/cities.tsv` is built from the GeoNames "cities15000" place list, the country list and the first-level administrative
names, from https://download.geonames.org/export/dump/. It is used only for the optional Location setting, entirely on VibhavGPT's own
servers: no request goes to GeoNames or any other service when a place is looked up.

GeoNames data is licensed under the Creative Commons Attribution 4.0 International licence
(https://creativecommons.org/licenses/by/4.0/). Source: https://www.geonames.org/. The file was reduced to the columns the lookup
needs (id, name, ASCII name, latitude and longitude rounded to three decimals, country, region, timezone, population); it is rebuilt
with `scripts/build-location-data.mjs`.

## Planet photographs

`frontend/public/planets/earth-sphere.webp` is cropped from "The Blue Marble" taken by the Apollo 17 crew
(NASA/Apollo 17 crew; taken by either Harrison Schmitt or Ron Evans), 1972, via Wikimedia Commons
(https://commons.wikimedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg). Wikimedia Commons lists it as public domain
(a work of NASA); the credit is kept here out of courtesy.

`frontend/public/planets/jupiter-sphere.webp` is cropped from "Jupiter and its shrunken Great Red Spot", Hubble Space Telescope, 2014
(NASA, ESA, and A. Simon, Goddard Space Flight Center), via Wikimedia Commons
(https://commons.wikimedia.org/wiki/File:Jupiter_and_its_shrunken_Great_Red_Spot.jpg), listed there as public domain. ESA/Hubble also
publishes this image under Creative Commons Attribution 4.0 (https://www.spacetelescope.org/images/heic1410a/), so the full credit
"NASA, ESA, and A. Simon (Goddard Space Flight Center)" is kept here to satisfy either.

Both were cut to a circle and resized to 512 px; nothing else was changed. The shading on the page is painted in CSS.

## HoloMosaic background (React Bits)

`frontend/src/components/holo/HoloMosaic.jsx` and `HoloMosaic.css` are React Bits' HoloMosaic background by David Haz, unchanged from
the JS + CSS variant at github.com/DavidHDev/react-bits (`src/content/Backgrounds/HoloMosaic/`, last changed in upstream commit
e8342e2, 2026-11-16). Copyright (c) 2026 David Haz. It is used under the MIT + Commons Clause License Condition v1.0, kept in full
beside it as `HoloMosaic.LICENSE.md`: it may be used as part of an application, website or product, but the component itself may not
be sold, sublicensed or redistributed on its own. VibhavGPT's own wrapper is `HoloBackdrop.jsx`.

## Document figure font: Liberation Sans

Charts and diagrams drawn into generated documents label their text with Liberation Sans Regular and Bold, bundled in `src/generation/assets/fonts/` (copied unchanged from `pdfjs-dist/standard_fonts`). Copyright (c) 2010 Google Corporation, with Reserved Font Arimo, Tinos and Cousine; Copyright (c) 2012 Red Hat, Inc., with Reserved Font Name Liberation. Licensed under the SIL Open Font License, Version 1.1; the full licence is in `src/generation/assets/fonts/LICENSE_LIBERATION`.

## Headline font: Source Serif 4

The headlines on the signed-out entrance, sign-in, pricing and FAQ use Source Serif 4 (the Latin optical-size subset, served from `frontend/public/fonts/v1/source-serif-4/`). Copyright 2014 The Source Serif 4 Project Authors. Licensed under the SIL Open Font License, Version 1.1; the full licence is `OFL.txt` beside the file.
