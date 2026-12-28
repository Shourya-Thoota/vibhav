// Fixed origin: the Brave credential must never reach a legacy/custom URL.
const webEndpoint = "https://api.search.brave.com/res/v1/web/search";
const endpoint = "https://api.search.brave.com/res/v1/llm/context";
const freshness = { day:"pd", week:"pw", month:"pm", year:"py" };

export function braveRequest(query, { key, timeRange, window, domains, research, web }) {
  const body = {
    q: query.trim().split(/\s+/).slice(0,75).join(" ").slice(0,600),
    // A period the question names (date-window.js) is sent as Brave's custom range: only pages dated in it are used.
    freshness: window?.from && window?.to ? `${window.from}to${window.to}` : freshness[timeRange],
    ...(web ? {count: 10, text_decorations:false, extra_snippets:true, result_filter:["web"]}
      : {maximum_number_of_tokens: research ? 16384 : 8192, enable_local:false}),
    safesearch: "moderate",
    spellcheck: false,
  };
  // Only static domain lists come from the server. The response still has
  // to pass the shared hostname, freshness and evidence checks.
  if (domains?.length) body.goggles = domains.map(host => "$boost=5,site=" + host).join("\n");
  return {url:web ? webEndpoint : endpoint, headers:{"X-Subscription-Token":key}, body};
}

export function braveResults(data,web) {
  if (web && !data?.error && (Array.isArray(data?.web?.results) || (data?.type==="search" && !data.web && data.query))) {
    const pages = data.web?.results ?? [];
    return {results:pages.flatMap(page=>{
      if (typeof page?.url !== "string") return [];
      const text = [page.description,...(Array.isArray(page.extra_snippets) ? page.extra_snippets : [])]
        .filter(value=>typeof value==="string" && value.trim()).join("\n");
      return text ? [{title:page.title,url:page.url,content:text,published_date:page.page_age}] : [];
    })};
  }
  if (web) throw Object.assign(new Error("Invalid web response"),{code:"provider"});
  const pages = data?.grounding?.generic;
  if (data?.error || !Array.isArray(pages)) {
    throw Object.assign(new Error("Invalid search response"), {code:"provider"});
  }
  const results = [];
  for (const page of pages) {
    if (typeof page?.url !== "string" || !Array.isArray(page.snippets)) continue;
    const metadata = data.sources?.[page.url];
    const chunks = page.snippets.filter(chunk => typeof chunk === "string" && chunk.trim());
    const raw = [...new Set(chunks)].join("\n").trim();
    if (!raw) continue;
    // Never substitute the index crawl timestamp for a publication date.
    const date = Array.isArray(metadata?.age) ? metadata.age[1] : null;
    results.push({
      url:page.url, title:page.title || metadata?.title, raw_content:raw,
      published_date:typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    });
  }
  return {results};
}
