# Connector logos: sources and use

These are the marks shown for connectors in Extensions, Settings, the composer's mention menu, approval cards and
chat. Each one is the service's own artwork, taken from the service's own site, its own CDN, or its own published
package, and bundled here. The app never loads a logo from another site.

`manifest.json` lists every entry in the directory (the available connectors and the planned ones), with:

- `status`
  - `official`: a mark from the service's own source
  - `fallback`: no suitable asset was bundled, so the app shows a plain monogram
  - `product`: VibhavGPT's own icon, drawn in `ServiceLogo.jsx`
- `source`: the exact file that was downloaded
- `via`: where the source was found
  - `declared by <page>`: the icon that page declares, through `<link rel="icon">`, an apple-touch icon or its web manifest
  - `google-cdn`: Google's product-icon CDN
  - `microsoft-cdn`: Microsoft's product-icon CDN
- `guidelines`: the service's brand page, where one exists
- `retrieved`: the date of the download
- `note` and `reason`: anything a reviewer should know

## Usage review

“Official” describes the recorded origin only. It does not establish a redistribution license, trademark
permission or an endorsement. A website icon alone does not establish approval for use inside a product.
Before publishing, confirm the applicable integration terms, permitted asset, size, clear space and attribution
for each service. Where rights are uncertain, obtain permission or use the monogram.

## Rules

- **Use a mark only to name the service.** These are trademarks of their owners. VibhavGPT shows them only to identify
  the service a connector reaches. Don't use them in marketing, and
  don't imply that a service endorses VibhavGPT.
- **Don't alter a mark.** No recolouring, cropping or redrawing.
  - In the dark sky a mark sits on a light tile (`--logo-tile`), so a dark mark stays visible without being changed.
  - `.service-logo--asset` sets the tile; `.ext-logo` is the tile in the directory.
- **Prefer an honest fallback to a wrong mark.** A service whose page offers only its parent company's mark gets the
  monogram. For example, Segment and SendGrid pages declare Twilio's mark, and Freshdesk declares Freshworks'. So does a
  service whose mark is white on a clear ground, because it disappears on the tile. Each has a `reason` in the manifest.
- **Keep everything local and sanitized.**
  - SVGs pass through `scripts/logos/sanitize-svg.mjs`. That is an allowlist: shapes, gradients, clips and masks only. No
    scripts, styles, links, images or external references.
  - PNGs are at most 192 px.
  - `test/service-logos.test.js` checks both rules.

## Known limits

- **Low resolution.** The bundled Zoom touch icon is 72 px, so it is soft at 40 px on a 2x screen. Replace it only after confirming the appropriate asset and terms with Zoom.
- **Asana.** Asana's brand CDN refused automated requests, so its mark is the 100 px icon that asana.com declares.
- **Not the primary logo.** Some marks are the app icon a service declares for its site, not the logo on its brand
  page: Airtable, Linear, Toggl Track, Outlook and others. They are the services' own artwork, but a brand-kit file is
  better where one can be downloaded.
- **Planned connectors.** 61 planned entries and one unpublished legacy bundle (google_workspace) use fallbacks. Their sites declared no
  SVG or PNG of at least 96 px, or refused the request, or the mark was rejected on review. Each needs its mark from the
  service's brand page before the connector ships.

## Adding or replacing a mark

1. Download the mark from the service's brand page or its own site. Prefer an SVG, or a square PNG of at least 96 px.
2. Run `node scripts/logos/add-logo.mjs <id> <file> <source url> [brand page url]`. The id is the connector id, after
   `resolveServiceLogoId`.
3. Look at the mark at 40, 28 and 16 px on the light and the dark ground. Then run
   `node --test test/service-logos.test.js`.
