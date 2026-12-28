// A reply's Markdown, built as elements and text nodes only, never parsed as HTML: replies can repeat what web pages say. Images are
// not loaded and only http and https links become links.
const INLINE = /(`+)([\s\S]*?)\1|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^*\s][^*]*?)\*|\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/;

const element = (tag, className) => Object.assign(document.createElement(tag), className ? { className } : {});

function link(address, label) {
  const anchor = element("a");
  anchor.href = address;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.append(label);
  return anchor;
}

function inline(parent, text, depth = 0) {
  let rest = text;
  while (rest) {
    const match = depth < 4 ? INLINE.exec(rest) : null;
    if (!match) break;
    parent.append(rest.slice(0, match.index));
    const [whole, , code, strong, strongAlt, emphasis, label, address, bare] = match;
    if (code !== undefined) {
      const node = element("code");
      node.textContent = code;
      parent.append(node);
    } else if (strong !== undefined || strongAlt !== undefined || emphasis !== undefined) {
      const node = element(emphasis === undefined ? "strong" : "em");
      inline(node, strong ?? strongAlt ?? emphasis, depth + 1);
      parent.append(node);
    } else if (address !== undefined) {
      // The address stays in the title, so a link can't pass itself off as another one.
      const node = link(address, label || address);
      node.title = address;
      parent.append(node);
    } else {
      parent.append(link(bare, bare));
    }
    rest = rest.slice(match.index + whole.length);
  }
  parent.append(rest);
}

export function renderMarkdown(source) {
  const root = document.createDocumentFragment();
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  let paragraph = [];
  let list = null;
  const flush = () => {
    if (paragraph.length) {
      const node = element("p");
      inline(node, paragraph.join("\n"));
      root.append(node);
    }
    paragraph = [];
    list = null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const body = [];
      for (index += 1; index < lines.length && !lines[index].trimStart().startsWith(fence[1]); index += 1) body.push(lines[index]);
      const pre = element("pre");
      const code = element("code");
      code.textContent = body.join("\n");
      pre.append(code);
      root.append(pre);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^\s*(?:([-*+])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const node = element(heading[1].length < 3 ? "h3" : "h4");
      inline(node, heading[2]);
      root.append(node);
    } else if (item) {
      const tag = item[1] ? "ul" : "ol";
      if (!list || list.tagName.toLowerCase() !== tag) {
        flush();
        list = element(tag);
        if (tag === "ol") list.start = Number(item[2]);
        root.append(list);
      }
      const node = element("li");
      inline(node, item[3]);
      list.append(node);
    } else if (/^>\s?/.test(line)) {
      flush();
      const body = [];
      for (; index < lines.length && /^>\s?/.test(lines[index]); index += 1) body.push(lines[index].replace(/^>\s?/, ""));
      index -= 1;
      const quote = element("blockquote");
      inline(quote, body.join("\n"));
      root.append(quote);
    } else if (!line.trim()) {
      flush();
    } else if (list && /^\s{2,}/.test(line)) {
      list.lastElementChild.append("\n");
      inline(list.lastElementChild, line.trim());
    } else {
      if (list) flush();
      paragraph.push(line);
    }
  }
  flush();
  return root;
}
