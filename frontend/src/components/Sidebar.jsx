import { useEffect, useState } from "react";
import {
  BarChart3, Blocks, Brain, Code, CreditCard, FolderOpen, GraduationCap, Image as ImageIcon, LayoutGrid, LogOut, MessageSquare,
  Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Search, Settings as SettingsIcon, ShoppingBag, SquarePen, Sun,
  Trash2, X, BookOpenText,
} from "lucide-react";
import { Field, IconButton, Menu, MenuItem, MenuLabel, MenuSeparator, Modal } from "./ui.jsx";
import { AccountBillingMenu } from "./AccountBillingMenu.jsx";
import Avatar from "./Avatar.jsx";
import ConversationLibrary from "./ConversationLibrary.jsx";
import { visibleAppLinks } from "../desktop-app.js";
import { groupHistory } from "../sidebar-history.js";
import { productPath } from "../product-modes.js";

// The one page that lists the Android and Windows apps; each links on to its own download page.
const APPS_HUB_PATH = "/apps";
// The one page that links to the public source code and the YouTube channel.
const SOURCES_PATH = "/sources";
// The existing merch store, linked as it is.
const MERCH_STORE_URL = "https://store.vibhavgpt.com";

const ICON = { size: 18, strokeWidth: 1.75, "aria-hidden": true };

// One session list for Image and Build (Chat and Study use ConversationLibrary, which adds projects), scoped to one product mode.
function ConversationHistory({ api, activeId, revision, onOpen, onNew, productMode = "chat", heading = "Recent", emptyLabel = "Your past chats will appear here." }) {
  const [conversations, setConversations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState(null);
  const [title, setTitle] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api("/api/chat/conversations")
      .then((result) => { if (!cancelled) setConversations((result.conversations ?? []).filter((item) => (item.mode ?? "chat") === productMode)); })
      .catch((err) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [revision, productMode]);

  async function saveRename(event) {
    event.preventDefault();
    if (!renaming) return;
    try {
      const result = await api(`/api/chat/conversations/${renaming.id}`, { method: "PATCH", body: JSON.stringify({ title }) });
      setConversations((items) => items.map((item) => item.id === result.conversation.id ? result.conversation : item));
      setRenaming(null);
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove(conversation) {
    if (!window.confirm(`Delete “${conversation.title}”? This cannot be undone.`)) return;
    try {
      await api(`/api/chat/conversations/${conversation.id}`, { method: "DELETE" });
      setConversations((items) => items.filter((item) => item.id !== conversation.id));
      if (activeId === conversation.id) onNew();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section className="conversation-history sb-history" aria-label={heading}>
      <div className="sb-section__head">
        <h2 className="sb-section__title">{heading}</h2>
        {loading && <span className="sb-section__status" role="status">Loading…</span>}
      </div>
      <div className="conversation-history__list" data-scroll="history">
        {error && <p className="conversation-history__error" role="alert">{error}</p>}
        {!loading && !conversations.length && <p className="conversation-history__empty">{emptyLabel}</p>}
        {groupHistory(conversations).map((group) => (
          <div className="library__when-group" key={group.label} role="group" aria-label={group.label}>
            <p className="library__when" aria-hidden="true">{group.label}</p>
            {group.items.map((conversation) => {
              const active = conversation.id === activeId;
              const name = conversation.title || "Untitled chat";
              return (
                <div className="conversation-item" key={conversation.id} data-active={active || undefined}>
                  <button type="button" className="conversation-item__open" title={name} aria-current={active ? "page" : undefined} onClick={() => onOpen(conversation.id)}>
                    <span>{name}</span>
                  </button>
                  <Menu
                    label={`Chat options for ${name}`}
                    align="end"
                    trigger={({ ref, open, toggle }) => (
                      <button ref={ref} type="button" className="conversation-item__actions" aria-label={`Chat options for ${name}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
                        <MoreHorizontal size={16} strokeWidth={2} aria-hidden="true" />
                      </button>
                    )}
                  >
                    <MenuItem icon={<Pencil size={15} />} onSelect={() => { setRenaming(conversation); setTitle(conversation.title); }}>Rename</MenuItem>
                    <MenuItem icon={<Trash2 size={15} />} tone="danger" onSelect={() => remove(conversation)}>Delete</MenuItem>
                  </Menu>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <Modal open={Boolean(renaming)} onClose={() => setRenaming(null)} eyebrow="Conversation" title="Rename chat" description="Choose a short title you’ll recognize later." onSubmit={saveRename}>
        <Field label="Title">
          <input className="input" autoFocus maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <div className="ui-modal__actions">
          <button type="button" className="btn btn--quiet" onClick={() => setRenaming(null)}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={!title.trim()}>Save name</button>
        </div>
      </Modal>
    </section>
  );
}

// The workspaces, in one list. Each is a product mode of the same chat screen; switching keeps each mode's own conversation.
const WORKSPACES = [
  { mode: "chat", label: "Chat", Icon: MessageSquare },
  { mode: "study", label: "Study", Icon: GraduationCap },
  { mode: "image", label: "Images", Icon: ImageIcon },
  { mode: "build", label: "Build", Icon: Code },
];

// Secondary destinations live in the account menu, so the permanent column stays short. Each still honours
// Settings > Appearance > Sidebar (src/profile/preferences.js SIDEBAR_ITEM_IDS). Apps and the merch store are webOnly: the
// desktop app (desktop-app.js) has its own installer and loads every vibhavgpt.com address inside its window.
const RESOURCE_LINKS = [
  { id: "apps", href: APPS_HUB_PATH, label: "Apps", icon: <LayoutGrid size={16} />, webOnly: true },
  { id: "merch", href: MERCH_STORE_URL, label: "Merch Store", icon: <ShoppingBag size={16} />, external: true, webOnly: true },
];

/** The account menu's links to Apps and the merch store: web-only, and each can be hidden in Settings > Appearance > Sidebar. */
export function ResourceMenuItems({ hidden = new Set() }) {
  const links = visibleAppLinks(RESOURCE_LINKS).filter((link) => !hidden.has(link.id));
  if (!links.length) return null;
  return (
    <>
      <MenuSeparator />
      {links.map((link) => (
        <MenuItem key={link.id} icon={link.icon} href={link.href} target={link.external ? "_blank" : "_self"}>{link.label}</MenuItem>
      ))}
    </>
  );
}

const isPlainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * The app's navigation: one column for every workspace, so nothing moves when you switch between Chat, Study, Images and Build.
 *   head    the wordmark, search and the collapse control
 *   nav     New chat, the four workspaces, Extensions and Sources
 *   body    Projects and the current workspace's history (Chat and Study), or its session list (Images and Build); the only part
 *           that scrolls
 *   foot    the account: avatar, name, plan, Settings; the menu holds Library, Memory, usage, billing, Apps and the store
 * The collapsed rail keeps the head, nav and account as icons, each with an explicit name and a tooltip.
 */
export default function Sidebar({
  variant,
  api,
  user,
  appearance,
  rail,
  sidebarOpen,
  setSidebarOpen,
  setCollapsed,
  brand,
  tierKey,
  tierLabel,
  page,
  go,
  newChat,
  newChatInGroup,
  openConversation,
  onOpenImageSession,
  onSearch,
  activeConversationId,
  historyRevision,
  onSignOut,
  // Items hidden in Settings > Appearance > Sidebar. Chat, New chat, search and the account menu are never hidden.
  hiddenItems = [],
  onSwitchMode,
  // The image being generated in the background, if any ({ status: "generating" | "done" | "failed" }).
  imageJob = null,
}) {
  const hidden = new Set(hiddenItems);
  const isBuild = variant === "build";
  const navigate = (event, target) => {
    if (!isPlainClick(event)) return;
    event.preventDefault(); go(target);
  };
  // In the rail every control is an icon, so each carries an explicit accessible name and the same text as a tooltip: one
  // fixed-position label shown for hover and for keyboard focus (a native title shows for hover only, and the rail clips anything
  // wider than itself). Escape dismisses it.
  const [tip, setTip] = useState(null);
  const railProps = (label) => (rail ? { "aria-label": label, "data-rail-label": label } : {});
  const showTip = (event) => {
    const target = rail ? event.target.closest?.("[data-rail-label]") : null;
    if (!target) { setTip(null); return; }
    const box = target.getBoundingClientRect();
    setTip({ label: target.getAttribute("data-rail-label"), top: box.top + box.height / 2, left: event.currentTarget.getBoundingClientRect().right + 6 });
  };
  const displayName = user.name?.trim() || user.email.split("@")[0];
  const newLabel = { study: "New study session", image: "New image", build: "New build" }[variant] ?? "New chat";
  const searchLabel = isBuild ? "Search builds" : "Search chats";
  const shortcut = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘K" : "Ctrl K";
  // On a fresh conversation the New row is the selected one: the workspace row would point at the same place.
  const newSelected = page === "chat" && !activeConversationId;
  const historyProps = {
    chat: { heading: "Recent", emptyLabel: "Your chats will appear here.", onOpen: openConversation },
    study: { heading: "Recent", emptyLabel: "Your study sessions will appear here.", onOpen: openConversation },
    image: { heading: "Image sessions", emptyLabel: "Your image sessions will appear here.", onOpen: onOpenImageSession },
    build: { heading: "Builds", emptyLabel: "Your builds will appear here.", onOpen: (id) => openConversation(id, "build") },
  }[variant];
  const switchTo = (event, mode) => {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    setSidebarOpen(false);
    onSwitchMode?.(mode);
  };
  const imageBusy = imageJob && !(variant === "image" && page === "chat");
  const planLine = tierKey === "free" ? "Free plan" : tierKey === "checking" ? "Checking plan…" : `${tierLabel} plan`;

  return (
    <aside
      className="sidebar sb"
      data-open={sidebarOpen}
      data-rail={rail || undefined}
      aria-label="Navigation"
      data-variant={variant}
      onMouseOver={showTip}
      onMouseLeave={() => setTip(null)}
      onFocus={showTip}
      onBlur={() => setTip(null)}
      onKeyDown={(event) => { if (event.key === "Escape") setTip(null); }}
    >
      <div className="sidebar__head sb-head">
        {brand}
        <div className="sb-head__actions">
          {!rail && onSearch && (
            <button type="button" className="sb-icon sb-search" aria-label={searchLabel} aria-keyshortcuts="Control+K Meta+K" title={`${searchLabel} (${shortcut})`} onClick={onSearch}>
              <Search {...ICON} />
            </button>
          )}
          <IconButton className="sidebar__toggle sb-icon" label={rail ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed((value) => !value)}>
            {rail ? <PanelLeftOpen {...ICON} /> : <PanelLeftClose {...ICON} />}
          </IconButton>
          <IconButton className="sidebar__close sb-icon" label="Close navigation" onClick={() => setSidebarOpen(false)}>
            <X {...ICON} />
          </IconButton>
        </div>
      </div>

      <nav className="sb-nav" aria-label="Main">
        <button type="button" className="sb-row sb-row--new" data-active={newSelected || undefined} onClick={newChat} {...railProps(newLabel)}>
          <SquarePen {...ICON} />
          {!rail && <span className="sb-row__label">{newLabel}</span>}
        </button>
        {rail && onSearch && (
          <button type="button" className="sb-row" aria-keyshortcuts="Control+K Meta+K" onClick={onSearch} {...railProps(searchLabel)}>
            <Search {...ICON} />
          </button>
        )}
        {WORKSPACES.map(({ mode, label, Icon }) => {
          const active = page === "chat" && variant === mode && !newSelected;
          const current = page === "chat" && variant === mode;
          return (
            <a key={mode} href={productPath(mode)} className="sb-row" data-active={active || undefined} data-current={current || undefined}
              aria-current={current ? "page" : undefined} onClick={(event) => switchTo(event, mode)} {...railProps(label)}>
              <Icon {...ICON} />
              {!rail && <span className="sb-row__label">{label}</span>}
              {mode === "image" && imageBusy && (
                <>
                  <span className="sb-row__dot" data-state={imageJob.status} aria-hidden="true" />
                  <span className="sr-only">{imageJob.status === "generating" ? " (generating)" : imageJob.status === "done" ? " (image ready)" : " (image failed)"}</span>
                </>
              )}
            </a>
          );
        })}
        {!hidden.has("extensions") && (
          <a href="/app/extensions" className="sb-row" data-active={page === "extensions" || undefined} aria-current={page === "extensions" ? "page" : undefined}
            onClick={(event) => { if (!isPlainClick(event)) return; event.preventDefault(); setSidebarOpen(false); go("extensions"); }} {...railProps("Extensions")}>
            <Blocks {...ICON} />
            {!rail && <span className="sb-row__label">Extensions</span>}
          </a>
        )}
        {!hidden.has("sources") && (
          <a href={SOURCES_PATH} className="sb-row" {...railProps("Sources")}>
            <BookOpenText {...ICON} />
            {!rail && <span className="sb-row__label">Sources</span>}
          </a>
        )}
      </nav>

      {!rail && (variant === "chat" || variant === "study") && (
        <ConversationLibrary
          api={api}
          productMode={variant}
          activeId={activeConversationId}
          revision={historyRevision}
          onNew={newChat}
          onNewInGroup={newChatInGroup}
          showProjects={!hidden.has("projects")}
          {...historyProps}
        />
      )}
      {!rail && (variant === "image" || isBuild) && (
        <ConversationHistory
          api={api}
          productMode={variant}
          activeId={activeConversationId}
          revision={historyRevision}
          onNew={newChat}
          {...historyProps}
        />
      )}
      {rail && <div className="sb-fill" aria-hidden="true" />}

      <div className="sidebar__foot sb-foot">
        <div className="account-row">
          <Menu
            label="Account"
            placement="top"
            align="workspace"
            panelClassName="account-menu"
            trigger={({ ref, open, toggle }) => (
              <button ref={ref} type="button" className="account" aria-expanded={open} aria-haspopup="menu" onClick={toggle} {...railProps(`Account menu, ${displayName}`)}>
                <Avatar user={user} displayName={displayName} />
                {!rail && (
                  <span className="account__copy">
                    <strong>{displayName}</strong>
                    <small>{planLine}</small>
                  </span>
                )}
              </button>
            )}
          >
            <MenuLabel>{user.email}</MenuLabel>
            <MenuItem icon={<SettingsIcon size={16} />} current={page === "settings"} href="/app/settings/account" target="_self" onSelect={(event) => navigate(event, "settings")}>Settings</MenuItem>
            {!hidden.has("library") && <MenuItem icon={<FolderOpen size={16} />} current={page === "library"} href="/app/library" target="_self" onSelect={(event) => navigate(event, "library")}>Library</MenuItem>}
            {!hidden.has("memory") && <MenuItem icon={<Brain size={16} />} current={page === "memory"} href="/app/memory" target="_self" onSelect={(event) => navigate(event, "memory")}>Memory</MenuItem>}
            <MenuItem icon={<BarChart3 size={16} />} current={page === "usage"} href="/app/usage" target="_self" onSelect={(event) => navigate(event, "usage")}>Usage & limits</MenuItem>
            {!hidden.has("billing") && <MenuItem icon={<CreditCard size={16} />} current={page === "billing"} href="/app/billing" target="_self" onSelect={(event) => navigate(event, "billing")}>{tierKey === "free" ? "Upgrade plan" : "Plan and billing"}</MenuItem>}
            <AccountBillingMenu api={api} userId={user.id} />
            <ResourceMenuItems hidden={hidden} />
            <MenuSeparator />
            <MenuItem
              icon={appearance.resolved === "light" ? <Moon size={16} /> : <Sun size={16} />}
              onSelect={() => appearance.setThemeId(appearance.resolved === "light" ? "dark" : "light")}
            >
              {appearance.resolved === "light" ? "Switch to Deep Space" : "Switch to Daybreak"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<LogOut size={16} />} tone="danger" onSelect={onSignOut}>Sign out</MenuItem>
          </Menu>
          {!rail && (
            <button type="button" className="account__settings-btn sb-icon" title="Settings" aria-label="Settings" onClick={(event) => navigate(event, "settings")}>
              <SettingsIcon {...ICON} />
            </button>
          )}
        </div>
      </div>
      {rail && tip && <span className="sidebar__tip" aria-hidden="true" style={{ top: tip.top, left: tip.left }}>{tip.label}</span>}
    </aside>
  );
}
