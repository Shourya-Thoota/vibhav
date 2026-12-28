# Third-party notices for `components/ui`

Two components in this folder were supplied from outside the project. Their
attribution is kept here and in the header comment of each file.

## `tilted-grid-hero.tsx`

Supplied as the "Scroll Tilted Grid, turned on its side" hero component. The
source came with no licence text, so none is reproduced here. Its header
comment is kept exactly as supplied. If a licence is later published for it,
add it to this file.

## `orbit-showcase.tsx`

Adapted from a supplied "Dish Orbit Carousel" component (React, GSAP and its ScrollTrigger plugin). The supplied source came
with no licence text, so none is reproduced here. What changed is listed in the header comment of the file: the food content,
rating, chef, likes and the embedded font are gone, and the data, links, colours and artwork are this project's own.

It depends on **GSAP 3.15.1** (the `gsap` package on npm, pinned exactly in `frontend/package.json`). GSAP is not part of this
repository; it is installed from npm and bundled into one lazily loaded chunk of the home page. It is **not** MIT. It is released
under the GSAP "Standard 'no charge' license", `https://gsap.com/standard-license`, owned by Webflow, Inc. (GreenSock). From the
terms as published when it was added (2026-11-07):

- Use is free of charge, in commercial and non-commercial websites, web applications and digital interfaces. All plugins,
  including ones that were once members-only, are covered. The published FAQ says commercial projects need no payment.
- The one prohibited use is putting GSAP in a tool that lets users build visual animations without code and so competes with
  Webflow's visual animation builder. VibhavGPT is not such a tool.
- Intellectual property in GSAP stays with Webflow. Webflow may terminate the licence if its terms are broken, and may update the
  terms by posting them.

Compatibility with this repository's own licence (AGPL-3.0-only) has not been settled. The GSAP licence is a free-to-use
proprietary licence, not an open-source one, and it adds restrictions of its own. Whether bundling it fits the AGPL is a
decision for the owner (and counsel if wanted); it is recorded here so it is not forgotten.

The homepage's glass logo reveal (`liquid-glass-logo-reveal.tsx`, MIT, from zanwei/glass-icon-reveal) and its background
(`splash-cursor.jsx`, React Bits, MIT + Commons Clause) were removed with the homepage redesign of 2026-11-20, so their notices
are no longer needed here; they remain in the repository's history.
