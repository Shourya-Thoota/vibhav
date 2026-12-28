# Teacher acceptance

Use Node 22 with project dependencies installed. From the repository root, set TEACHER_OUTPUT to a new private directory for the six DOCX files or omit it to test without exporting.

    node --experimental-test-module-mocks --import ./test/setup-env.js --test test/teacher-readiness.test.js

The cases use synthetic course notes, a local HTTP server, PGlite with project migrations, Skills selection and reference loading, plan validation, document rendering, storage and owner-only downloads. Authentication, language model responses, image provider responses and credit balances are fixtures. No provider key or payment is required. The test intercepts outbound requests. Never point this suite at a live service.

Each student file must have two US Letter pages. Inspect the shared stimulus and a legible labeled diagram on the first page, then four questions and writing space on the second. Print only student files for learners. Each teacher key must fit on one separate page. Recheck every question against the source, compute the numerical answers independently and inspect diagram labels and direction. The revised question 4 must retain its original wording and add the requested prompt. A new figure, incorrect ownership, leaked answer, unsupported claim or unexplained debit fails acceptance.

The supplied model outputs are fixed. This verifies the data reaching the writer, orchestration and returned files. It cannot establish factual reliability of live models. A provider run requires separate authorization and a dedicated isolated account. With a hard budget and retries disabled, use one synthetic upload, one packet with one new image, one revision reusing that image and a text-only answer key. Include planner, reviewer, safety and image calls in the budget. Stop on any unbounded charge, unexpected tool use or additional image. Compare actual output with the same evidence and rubric.
