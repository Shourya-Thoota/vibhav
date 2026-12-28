# Build real-model smoke, 2026-11-23 (A+B)

What the real Tecton model wrote in the first real-model smoke of Build, kept verbatim as regression fixtures. Synthetic prompts only; no
credentials, user data or request metadata.

| File | Turn | Prompt |
|---|---|---|
| `A-model.json`, `A-reply.txt` | A, create | "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim" |
| `B-model.json`, `B-reply.txt` | B, edit of A | "Make it 110 mm across and 5 mm thick" |

Both descriptions are wrong for the request: the "rim" is a second **solid** cylinder over the plate, so the object is a raised disc, 8 mm
thick across its centre, with a 2 mm ledge at the edge. The replies describe it as "4 mm thick" / "5 mm thick" with "a raised rim 6 mm
high". Build saved exactly what was written (the pipeline worked); the design and the description did not match the request.

Used by `test/build-smoke-geometry.test.js` (the geometry checks must fail these) and as the source of the misleading-summary cases in
`test/build-reliability.test.js`.
