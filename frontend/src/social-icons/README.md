# Social icons

The eight social marks the site shows (frontend/src/social-links.js), copied unchanged from the simple-icons package, version 16.38.1
(https://github.com/simple-icons/simple-icons), which is released under CC0 1.0 (public domain). Only these eight files are copied; the
package is not a dependency. Each is a single 24 x 24 path; the site draws it in `currentColor`, so it follows the theme.

The path in social-links.js must stay identical to the file here (test/social-links.test.js checks it). To update a mark, replace its
file from a newer simple-icons release and copy the new path into social-links.js.
