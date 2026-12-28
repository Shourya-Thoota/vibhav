// "Add to Preferred Sources": Google's page for choosing the sites someone wants to see more of in Search, with our site typed in. One
// link per domain, because that page takes one at a time. The entrance (ice-preview) and the public footer (site-footer.js) both use these.
const preferred = (domain) => Object.freeze({ domain, label: `Add ${domain} to Preferred Sources`, href: `https://www.google.com/preferences/source?q=${domain}` });

export const PREFERRED_SOURCES = Object.freeze([preferred("vibhavgpt.com"), preferred("vibhavthoota.dev")]);

/** Google's own logo file, unchanged, as the link's icon. */
export const PREFERRED_MARK = '<img src="/brand/logos/google-g.png" width="16" height="16" alt="" />';
