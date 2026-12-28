# Inter

The homepage's one typeface (`frontend/public/home/index.html`).

- **Family:** Inter Variable, upright only (no italic). Weight axis 100–900, optical size axis 14–32.
- **Version:** Inter 4.1 (`Inter Variable Version 4.001;git-9221beed3`).
- **Source:** the official Inter project, https://rsms.me/inter/download/, which links the release archive
  https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip
  (33,707,794 bytes, SHA-256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`, downloaded 2026-11-20).
  The files here were made from `web/InterVariable.woff2` in that archive.
- **Licence:** SIL Open Font License 1.1, copyright 2016 The Inter Project Authors. The full licence is `OFL.txt` beside this file,
  copied unchanged from the archive's `LICENSE.txt`. The licence names no Reserved Font Name, so a subset may keep the name "Inter".
- **Cost:** none. No font was bought, trialled or taken from another site.

## Files

The upright variable font, split by Unicode range with fontTools 4.55.3 (`pyftsubset`, all layout features kept, WOFF2). The
`@font-face` rules in the homepage carry the same ranges, so the browser downloads a file only when a glyph from it is on the page.

| File | Ranges | Bytes |
|---|---|---|
| `inter-latin-wght-normal.woff2` | Basic Latin, Latin-1, common punctuation and symbols | 105,484 |
| `inter-latin-ext-wght-normal.woff2` | Latin Extended-A/B and Additional, IPA, extra currency signs | 135,700 |

Ranges: latin `U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD`;
latin-ext `U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF`.

Any other glyph, or a failed load, falls back to the platform's generic `sans-serif`. This folder is versioned (`v1/`) because
Caddy serves `/fonts/*` as immutable: a changed file must ship under a new folder.
