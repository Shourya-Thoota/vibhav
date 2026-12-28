// VibhavGPT Auto-Browser page helper. Injected only into the tab of a run the person started, in the extension's isolated world.
// It reads a bounded picture of what is visible and performs one action at a time. It never reads the value of a password,
// payment-card or other private field, and nothing on the page can tell it what to do.
(() => {
  if (globalThis.vibhavgptAgent) return;

  const SELECTOR = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable]:not([contenteditable=false]),[onclick],[aria-haspopup],[aria-expanded]";
  const PRIVATE_TEXT = "script,style,noscript,template,textarea,select,input,[contenteditable]:not([contenteditable=false]),[role=textbox]";
  const SKIPPED = new Set(["script", "style", "noscript", "template", "svg", "iframe", "frame", "canvas", "video", "audio", "object", "embed"]);
  const TYPED_INPUTS = /^(?:text|search|email|url|tel|number|date|datetime-local|month|time|week)$/;
  const BUTTON_INPUTS = new Set(["button", "submit", "reset", "image"]);
  const MENUS = "ul,menu,[role=menu]";
  // The arrow a menu row carries when it opens another: "Help & support >".
  const CHEVRON = /(?:[›»▸▶❯]|\s>)\s*$/;
  const HOVER = "data-vibhavgpt-hover";
  let registry = null;
  let pointed = [];
  let hoverStyle = null;

  // Document order, including open shadow trees. Bounded so a huge page cannot stall the tab.
  function walk(visit) {
    const stack = [document.body ?? document.documentElement];
    for (let budget = 30_000; stack.length && budget > 0; budget -= 1) {
      const node = stack.pop();
      visit(node);
      if (node.nodeType !== Node.ELEMENT_NODE || SKIPPED.has(node.localName)) continue;
      let children = (node.shadowRoot ?? node).childNodes;
      if (node.localName === "slot" && node.assignedNodes().length) children = node.assignedNodes();
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
    }
  }

  function visible(element) {
    let box = element;
    while (box.parentElement && getComputedStyle(box).display === "contents") box = box.parentElement;
    if (box.checkVisibility && !box.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })) return false;
    const rect = box.getBoundingClientRect();
    // Screen-reader-only and parked-off-the-page content is a common hiding place for instructions aimed at software.
    return rect.width >= 2 && rect.height >= 2 && rect.bottom + scrollY > 0 && rect.right + scrollX > 0;
  }
  const inViewport = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };

  // The words inside an element, without anything typed into a field inside it or text the page is not rendering (screen-reader
  // text is rendered, and is often an icon button's only name). `menus: false` also leaves out the closed menu a row carries.
  function words(node, limit = 300, { menus = true } = {}) {
    let out = "";
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
      acceptNode(item) {
        const parent = item.parentElement;
        if (!parent || parent.closest(PRIVATE_TEXT)) return NodeFilter.FILTER_REJECT;
        const menu = menus ? null : parent.closest(MENUS);
        if (menu && menu !== node && node.contains(menu)) return NodeFilter.FILTER_REJECT;
        if (parent !== node && parent.checkVisibility && !parent.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (out.length < limit && walker.nextNode()) out += ` ${walker.currentNode.nodeValue}`;
    return out.replace(/\s+/g, " ").trim().slice(0, limit);
  }

  const isField = (element) => (element.localName === "input" && !BUTTON_INPUTS.has(element.type))
    || element.localName === "textarea" || element.localName === "select" || element.isContentEditable
    || element.getAttribute("role") === "textbox";

  function nameOf(element) {
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const root = element.getRootNode();
      const found = labelledBy.split(/\s+/).map((id) => root.getElementById?.(id)).filter(Boolean).map((node) => words(node)).join(" ").trim();
      if (found) return found;
    }
    const aria = element.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    if (element.labels?.length) {
      const found = [...element.labels].map((label) => words(label)).join(" ").trim();
      if (found) return found;
    }
    // A button input's value is its printed label. No other input value is ever used as a name.
    if (element.localName === "input" && BUTTON_INPUTS.has(element.type)) {
      if (element.type === "image") return element.alt || "Submit";
      return element.value || (element.type === "submit" ? "Submit" : element.type === "reset" ? "Reset" : "");
    }
    if (!isField(element)) {
      const found = words(element, 300, { menus: false }) || words(element) || element.querySelector("img[alt]")?.alt;
      if (found) return found;
    }
    return element.getAttribute("title") || element.getAttribute("placeholder") || element.getAttribute("name") || "";
  }

  function implicitRole(element) {
    if (element.localName === "a") return "link";
    if (element.localName === "button" || element.localName === "summary") return "button";
    if (element.localName === "select") return "combobox";
    if (element.localName === "textarea" || element.isContentEditable) return "textbox";
    if (element.localName !== "input") return "";
    if (BUTTON_INPUTS.has(element.type)) return "button";
    return element.type === "checkbox" || element.type === "radio" ? element.type : "textbox";
  }

  function opensMenu(element) {
    const popup = element.getAttribute("aria-haspopup");
    return (popup !== null && popup !== "false") || element.getAttribute("aria-expanded") === "false"
      || (!isField(element) && CHEVRON.test(words(element, 80, { menus: false })));
  }

  // A menu row that is neither a link nor a button still has to be listed, or the menu under it can never be opened.
  function menuRow(element) {
    if (element.closest("a[href],button") || ![...element.childNodes].some((child) => child.textContent.trim())) return false;
    const own = [...element.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE || !child.firstElementChild).map((child) => (child.matches?.(MENUS) ? "" : child.textContent)).join(" ");
    return CHEVRON.test(own.trim()) && (Boolean(element.querySelector(MENUS)) || getComputedStyle(element).cursor === "pointer");
  }

  function describe(element, patterns) {
    const tag = element.localName;
    const type = tag === "input" || tag === "button" ? element.type : "";
    // A click also reaches whatever link or button surrounds the target, so what those would do counts as the target's own.
    const link = element.closest("a[href]");
    const button = element.closest("button,input");
    let name = nameOf(element).replace(/\s+/g, " ").trim().slice(0, 100);
    const outer = element.parentElement?.closest("a[href],button");
    const outerName = outer ? nameOf(outer).replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (outerName && !name.includes(outerName)) name = name ? `${name} (in “${outerName}”)` : outerName;
    const sensitive = isField(element) && (type === "password"
      || patterns.autocomplete.test(element.getAttribute("autocomplete") ?? "")
      || patterns.field.test([name, element.getAttribute("name"), element.id, element.getAttribute("placeholder"), element.getAttribute("aria-label")].filter(Boolean).join(" ")));
    const rect = element.getBoundingClientRect();
    const submits = Boolean(button?.form) && (button.type === "submit" || button.type === "image");
    const typeable = !sensitive && !element.readOnly && (tag === "textarea" || element.isContentEditable
      || element.getAttribute("role") === "textbox" || (tag === "input" && TYPED_INPUTS.test(type)));
    const out = {
      tag,
      role: element.getAttribute("role") || implicitRole(element),
      name,
      placeholder: element.getAttribute("placeholder") ?? "",
      type,
      bbox: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      inForm: Boolean(button?.form ?? element.closest("form")),
      submits,
      typeable,
      sensitive,
      disabled: element.disabled === true || element.getAttribute("aria-disabled") === "true",
    };
    if (sensitive) return out;
    if (link && typeof link.href === "string") {
      out.href = link.href;
      if (opensTab(link)) out.newTab = true;
    }
    if (opensMenu(element)) out.popup = true;
    if (submits && button.formAction) out.href = button.formAction;
    if (tag === "select") {
      out.options = [...element.options].slice(0, 20).map((option) => option.label);
      out.selected = element.selectedOptions[0]?.label ?? "";
    }
    if (tag === "input" && (type === "checkbox" || type === "radio")) out.checked = element.checked;
    else if (typeable && (tag === "input" || tag === "textarea")) out.filled = element.value.length > 0;
    return out;
  }

  // What must still be true of an element when the action reaches it.
  const fingerprint = (item) => JSON.stringify([item.tag, item.type, item.name, item.href ?? "", item.submits, item.sensitive]);

  function pageText(limit) {
    const parts = [];
    let block = null;
    let total = 0;
    walk((node) => {
      if (node.nodeType !== Node.TEXT_NODE || total > limit * 4) return;
      const value = node.nodeValue.replace(/\s+/g, " ").trim();
      const parent = node.parentElement ?? node.getRootNode().host;
      if (!value || !parent || parent.closest(PRIVATE_TEXT) || !visible(parent)) return;
      let holder = parent;
      while (holder.parentElement && getComputedStyle(holder).display.startsWith("inline")) holder = holder.parentElement;
      parts.push({ value: `${holder === block ? " " : "\n"}${value}`, near: inViewport(parent) });
      block = holder;
      total += value.length + 1;
    });
    // On a long page, what is on screen comes first in the budget, so scrolling shows the planner something new.
    let room = limit;
    for (const near of [true, false]) {
      for (const part of parts) {
        if (part.near !== near) continue;
        part.kept = part.value.length <= room;
        if (part.kept) room -= part.value.length;
      }
    }
    return { text: parts.filter((part) => part.kept).map((part) => part.value).join("").trim(), cut: parts.some((part) => !part.kept) };
  }

  function snapshot({ limits, fieldPattern, autocompletePattern, snapshotId }) {
    const patterns = { field: new RegExp(fieldPattern, "i"), autocomplete: new RegExp(autocompletePattern, "i") };
    let found = [];
    walk((node) => {
      if (node.nodeType !== Node.ELEMENT_NODE || !(node.matches(SELECTOR) || (node !== document.body && menuRow(node)))) return;
      if (node === document.body || (node.localName === "input" && (node.type === "hidden" || node.type === "file")) || !visible(node)) return;
      found.push(node);
    });
    let truncated = false;
    if (found.length > limits.elements) {
      truncated = true;
      const keep = new Set([...found.filter(inViewport), ...found.filter((element) => !inViewport(element))].slice(0, limits.elements));
      found = found.filter((element) => keep.has(element));
    }
    const elements = found.map((element, position) => ({ index: position + 1, ...describe(element, patterns) }));
    registry = { id: snapshotId, elements: found, prints: elements.map(fingerprint), patterns };
    const { text, cut } = pageText(limits.textChars);
    return { snapshotId, url: location.href, title: document.title, text, elements, truncated: truncated || cut };
  }

  function ring(element) {
    const rect = element.getBoundingClientRect();
    const box = document.createElement("div");
    box.setAttribute("data-vibhavgpt-ring", "");
    box.setAttribute("aria-hidden", "true");
    Object.assign(box.style, {
      position: "fixed", left: `${rect.x - 4}px`, top: `${rect.y - 4}px`, width: `${rect.width + 8}px`, height: `${rect.height + 8}px`,
      boxSizing: "border-box", border: "3px solid #2f6fed", borderRadius: "8px", boxShadow: "0 0 0 4px rgba(47,111,237,.3)",
      pointerEvents: "none", zIndex: "2147483647", margin: "0", padding: "0",
    });
    document.documentElement.append(box);
    setTimeout(() => box.remove(), 900);
  }

  // Whether following the link in a real click would open another tab.
  function opensTab(link) {
    const target = (link.target || document.querySelector("base[target]")?.target || "").toLowerCase();
    return /^https?:$/.test(link.protocol) && !["", "_self", "_top", "_parent"].includes(target);
  }

  // Scripted events do not move the browser's pointer, so a menu shown by CSS alone would stay shut. The page's :hover rules are
  // repeated for elements marked as pointed at. Stylesheets from another origin cannot be read, and are left as they are.
  function mirrorHover() {
    if (hoverStyle?.isConnected) return;
    const copy = (rules) => [...rules].map((rule) => {
      if (rule.selectorText?.includes(":hover")) return `${rule.selectorText.replaceAll(":hover", `[${HOVER}]`)}{${rule.style.cssText}}`;
      if (!rule.cssRules?.length) return "";
      const inner = copy(rule.cssRules);
      return inner ? `${rule.cssText.slice(0, rule.cssText.indexOf("{"))}{${inner}}` : "";
    }).join("");
    let css = "";
    for (const sheet of document.styleSheets) {
      try { css += copy(sheet.cssRules); } catch { /* another origin's stylesheet */ }
    }
    hoverStyle = document.createElement("style");
    hoverStyle.textContent = css;
    document.documentElement.append(hoverStyle);
  }

  function reset() {
    pointed = [];
    hoverStyle?.remove();
    hoverStyle = null;
    walk((node) => node.nodeType === Node.ELEMENT_NODE && node.removeAttribute(HOVER));
    document.documentElement.removeAttribute(HOVER);
  }

  function pointerAt(element) {
    const rect = element.getBoundingClientRect();
    const mouse = { bubbles: true, cancelable: true, composed: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 };
    return { mouse, pointer: { ...mouse, pointerType: "mouse", pointerId: 1, isPrimary: true } };
  }

  function moveOnto(element) {
    const { mouse, pointer } = pointerAt(element);
    element.dispatchEvent(new PointerEvent("pointerover", pointer));
    element.dispatchEvent(new MouseEvent("mouseover", mouse));
    // "Enter" events do not bubble: each element the pointer is now inside gets its own.
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      node.dispatchEvent(new PointerEvent("pointerenter", { ...pointer, bubbles: false }));
      node.dispatchEvent(new MouseEvent("mouseenter", { ...mouse, bubbles: false }));
    }
    element.dispatchEvent(new PointerEvent("pointermove", pointer));
    element.dispatchEvent(new MouseEvent("mousemove", mouse));
  }

  function pointAt(element) {
    // Moving to something inside an open menu keeps it open; moving elsewhere closes it.
    if (!pointed.some((other) => other.contains(element) || other.nextElementSibling?.contains(element) || (other.parentElement?.localName === "li" && other.parentElement.contains(element)))) reset();
    pointed.push(element);
    mirrorHover();
    for (let node = element; node; node = node.parentElement ?? node.getRootNode().host) node.setAttribute(HOVER, "");
    moveOnto(element);
    element.focus?.({ preventScroll: true });
  }

  // The events of a real click, in order: some menus open on the press rather than on the click.
  function press(element) {
    const { mouse, pointer } = pointerAt(element);
    moveOnto(element);
    element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, button: 0, buttons: 1 }));
    element.dispatchEvent(new MouseEvent("mousedown", { ...mouse, button: 0, buttons: 1 }));
    element.focus?.({ preventScroll: true });
    element.dispatchEvent(new PointerEvent("pointerup", { ...pointer, button: 0 }));
    element.dispatchEvent(new MouseEvent("mouseup", { ...mouse, button: 0 }));
    element.click();
  }

  async function perform({ snapshotId, action, delay }) {
    const refuse = (code) => ({ ok: false, code });
    if (!registry || registry.id !== snapshotId) return refuse("page_changed");
    if (action.action === "scroll") {
      const sign = action.value === "up" || action.value === "left" ? -1 : 1;
      const sideways = action.value === "left" || action.value === "right";
      scrollBy({ left: sideways ? sign * action.amount : 0, top: sideways ? 0 : sign * action.amount, behavior: "instant" });
      return { ok: true };
    }
    const element = registry.elements[action.targetIndex - 1];
    const same = () => element?.isConnected && visible(element) && fingerprint(describe(element, registry.patterns)) === registry.prints[action.targetIndex - 1];
    if (!same()) return refuse("page_changed");
    element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    ring(element);
    await new Promise((resolve) => setTimeout(resolve, delay));
    // The page had time to change while the ring was showing, so look again right before acting.
    if (!same()) return refuse("page_changed");
    const current = describe(element, registry.patterns);
    if (current.disabled) return refuse("disabled");
    if (action.action === "hover") {
      pointAt(element);
      return { ok: true };
    }
    if (action.action === "click") {
      // A scripted click cannot open a new tab. The panel is told where the link goes, and the person decides.
      const link = element.closest("a[href]");
      if (link && opensTab(link)) return { ok: true, newTab: link.href };
      const keepOpen = opensMenu(element);
      if (keepOpen) pointed.push(element);
      press(element);
      if (!keepOpen) reset();
      return { ok: true };
    }
    if (action.action === "type") {
      if (!current.typeable) return refuse("not_typeable");
      element.focus();
      if (element.localName === "input" || element.localName === "textarea") {
        const prototype = element.localName === "input" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, action.clearFirst ? action.value : element.value + action.value);
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: action.value }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        const range = document.createRange();
        range.selectNodeContents(element);
        if (!action.clearFirst) range.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.execCommand(action.value ? "insertText" : "delete", false, action.value);
      }
      return { ok: true };
    }
    if (action.action === "select" && element.localName === "select") {
      const wanted = action.value.trim().toLowerCase();
      const option = [...element.options].find((item) => item.value === action.value) ?? [...element.options].find((item) => item.label.trim().toLowerCase() === wanted);
      if (!option || option.disabled) return refuse("no_option");
      element.value = option.value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true };
    }
    return refuse("not_supported");
  }

  globalThis.vibhavgptAgent = Object.freeze({ snapshot, perform, reset });
})();
