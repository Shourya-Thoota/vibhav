# Build real-model smoke, 2026-11-23, third run (A+B)

What the real Tecton model wrote in the third real-model smoke, against commit `1e10274`. Kept verbatim; synthetic prompts only; no
credentials, user data or request metadata.

| File | Turn | What it is |
|---|---|---|
| `A-model.json` | A, "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim" | A plate plus a revolve whose profile `[[0,4],[50,4],[50,6],[47,6]]` only climbs the outside. Closed through the axis, it is a solid layer from z 4 to 6: a 6 mm solid disc, no rim. It was saved. |
| `B-draft-project-line.txt`, `B-draft-model.json` | B, "Make it 110 mm across and 5 mm thick" (first draft) | Declared `entry="model.stl"` (copied from the edit context, which showed the saved entry) and was refused as `bad_entry`. Its profile `[[0,5],[55,5],[55,7]]` is again a solid layer. |
| `B-repair-model.json` | B (the one repair) | A profile `[[0,5],[55,5]]` that encloses no area: it added nothing, and the saved shape was a plain 5 mm disc. |

All three are written with a trailing comma inside the profile, which the tolerant reader removes. These are the regression inputs for the
rim check, the generated-entry contract and the zero-area revolve refusal; do not replace them with corrected versions.
