import { mappedWrite } from "./write-policy.js";
import { outlookScopeAllows, resultMetadata, writeEvidence } from "./receipts.js";
import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { userConnectors, pendingToolActions } from "../db/schema.js";
import { config } from "../config.js";
import { driveWriteAllowedByScopes, extractGrantedScopesFromAccount, toolPermission } from "./permission-coverage.js";
import {
  COMPOSIO_TOOLKITS,
  TOOLKIT_METADATA,
  isComposioConfigured,
  initiateComposioConnection,
  checkComposioAccountStatus,
  listAllComposioConnections,
  revokeComposioConnection,
  TOOL_SLUG_MAP,
  executeComposioTool,
  accountBelongsToUser,
  accountGrantedToUser,
  verifiedAccountIds,
  sanitizeProviderError,
  uploadComposioFile,
} from "./composio-adapter.js";
import { driveFolderNeedsResolution, isDriveFolderId } from "./drive-upload.js";
import { isTextArtifact, loadArtifactForUpload } from "./drive-artifact.js";
import { accountReference } from "./account-reference.js";
import { claimAccountsByAlias, releaseOwnedAccount, setOwnershipDbForTest } from "./account-ownership.js";
import { mapConnectorError, sanitizeConnectorMetadata } from "./error-mapper.js";
import { EXTRA_CONNECTOR_IDS } from "./extra-tools.js";
import { BATCH0_CONNECTOR_IDS } from "./batch-0-tools.js";
import { ensureCommitBranch, parseRepository, BRANCH_READ_SLUG, REPOSITORY_READ_SLUG } from "./github-branch.js";
import { CONNECTOR_CATALOG } from "./connector-catalog.js";
import { computePayloadHash } from "./payload-hash.js";
import { destructiveReason, previewNote, requiresApproval, toolRisk } from "./tool-risk.js";
import { safeErrorSummary } from "./log-safe.js";
import { killSwitchBlock } from "./kill-switch.js";

export { mapConnectorError, sanitizeConnectorMetadata };

let activeDb = db;
export function setConnectorsDbForTest(client) {
  activeDb = client;
  setOwnershipDbForTest(client);
}

/**
 * Standard connector provider IDs (re-exported for consistency).
 */
export const CONNECTOR_PROVIDERS = COMPOSIO_TOOLKITS;
export { TOOLKIT_METADATA };


/**
 * Mapping of external tool names to their responsible connector integration.
 */
export const TOOL_TO_CONNECTOR_MAP = Object.freeze({
  find_repository: "github",
  read_file_contents: "github",
  stage_commit_edit: "github",
  github_create_issue: "github",
  github_create_pull_request: "github",
  github_commit_files: "github",
  github_get_repo: "github",
  github_list_repositories: "github",
  github_search_code: "github",
  github_list_issues: "github",
  github_list_pull_requests: "github",

  search_emails: "gmail",
  read_email: "gmail",
  draft_email: "gmail",
  gmail_send_email: "gmail",
  gmail_list_messages: "gmail",

  list_calendar_events: "googlecalendar",
  create_calendar_event: "googlecalendar",
  google_calendar_create_event: "googlecalendar",
  google_calendar_list_events: "googlecalendar",

  read_google_doc: "googledocs",
  append_to_google_doc: "googledocs",
  google_docs_create_document: "googledocs",
  google_docs_get_document: "googledocs",

  google_drive_upload_file: "googledrive",
  google_drive_search: "googledrive",

  google_sheets_search: "googlesheets",
  google_sheets_get_info: "googlesheets",
  google_sheets_values_get: "googlesheets",

  notion_create_page: "notion",
  notion_append_block_children: "notion",
  notion_search: "notion",
  notion_get_page: "notion",
  notion_query_database: "notion",

  slack_post_message: "slack",
  slack_send_dm: "slack",
  slack_list_channels: "slack",
  slack_search_messages: "slack",

  outlook_send_mail: "outlook",
  outlook_list_messages: "outlook",
  onedrive_upload_file: "one_drive",
  onedrive_search_files: "one_drive",

  googleslides_get_presentation: "googleslides",
  googleslides_create_presentation: "googleslides",
  googletasks_list_task_lists: "googletasks",
  googletasks_list_tasks: "googletasks",
  googletasks_insert_task: "googletasks",
  asana_list_workspaces: "asana",
  asana_list_tasks: "asana",
  todoist_list_projects: "todoist",
  todoist_list_tasks: "todoist",
  todoist_create_task: "todoist",
  calendly_get_user: "calendly",
  calendly_list_events: "calendly",
  figma_discover: "figma",
  zoom_list_meetings: "zoom",
  clickup_list_workspaces: "clickup",
  youtube_get_my_channel: "youtube",
  youtube_list_playlists: "youtube",
  youtube_search: "youtube",

  gitlab_list_issues: "gitlab",
  gitlab_get_project: "gitlab",
  linear_list_issues: "linear",
  linear_list_projects: "linear",
  jira_search_issues: "jira",
  jira_get_issue: "jira",
  trello_list_boards: "trello",
  trello_search: "trello",
  dropbox_list_folder: "dropbox",
  dropbox_search: "dropbox",
  airtable_list_records: "airtable",
  airtable_get_record: "airtable",

  weather: "weather",
  web_search: "web_search",
  ...EXTRA_CONNECTOR_IDS,
  // Batch 0 (batch-0-tools.js): every tool routed to its own connector, so a turn carries it only when that connector is loaded.
  ...BATCH0_CONNECTOR_IDS,
});

/** Every connector tool name the app knows: the routing map, the chat catalog, and each toolkit's published read and write actions. */
export const CONNECTOR_TOOL_NAMES = Object.freeze(new Set([
  ...Object.keys(TOOL_TO_CONNECTOR_MAP),
  ...CONNECTOR_CATALOG.map((entry) => entry.name),
  ...Object.values(TOOLKIT_METADATA).flatMap((toolkit) => [...(toolkit.readActions ?? []), ...(toolkit.writeActions ?? [])]),
]));

/**
 * Connector tools that need an approval card before anything runs: every known connector tool that is not listed as read in tool-risk.js.
 * Derived, never written by hand, so a tool nobody classified is gated (fails closed). Destructive tools are in it too.
 */
export const WRITE_MUTATION_TOOLS = Object.freeze(new Set([...CONNECTOR_TOOL_NAMES].filter(requiresApproval)));

/** Whether this tool call must go through an approval card: any connector tool (known or merely routed to a connector) not listed as read. */
export function isApprovalGatedTool(name) {
  return WRITE_MUTATION_TOOLS.has(name) || (Boolean(TOOL_TO_CONNECTOR_MAP[name]) && requiresApproval(name));
}

/** Legacy bundles that may already hold access for a published single-app connector. */
const CONNECTOR_BUNDLE_FALLBACKS = Object.freeze({
  gmail: ["google_workspace"],
  googledocs: ["google_workspace"],
  googledrive: ["google_workspace"],
  googlecalendar: ["google_workspace"],
  outlook: ["microsoft"],
  one_drive: ["microsoft"],
});

// The approval hash covers the whole payload, nested fields included (payload-hash.js).
export { computePayloadHash };

/**
 * Automatically syncs active connections from Composio into userConnectors.
 * Strictly scoped to the authenticated user ID and never overrides explicit user disconnects.
 */
export async function syncUserConnectorsFromComposio(userId) {
  if (!userId || !isComposioConfigured()) return;
  const connections = await listAllComposioConnections({ userId }).catch(() => null);
  if (!connections) return;

  // Retrieve existing user records to respect user intent (especially explicit disconnects)
  const existingRecords = await activeDb
    .select()
    .from(userConnectors)
    .where(eq(userConnectors.userId, userId));
  const existingMap = new Map(existingRecords.map((r) => [r.provider, r]));
  await claimAccountsByAlias(userId, Object.entries(connections).flatMap(([listedApp, entry]) => (Array.isArray(entry?.accounts) ? entry.accounts.map(a => ({...a, listedApp})) : [])));
  const owned = await verifiedAccountIds(userId);

  for (const toolkit of Object.values(TOOLKIT_METADATA)) {
    if (toolkit.authType === "system" || toolkit.catalogVisible === false) continue;

    // Do NOT automatically reconnect if the user has explicitly disconnected this provider
    const existing = existingMap.get(toolkit.id);
    if (existing?.status === "disconnected" || existing?.metadata?.authAttempt) {
      continue;
    }

    let activeAccount = null;
    let matchingApp = null;
    for (const app of [...(toolkit.apps || []), toolkit.id]) {
      const res = connections[app];
      if (res?.error || !Array.isArray(res?.accounts)) continue;
      // Only match accounts that belong to this user (never assign unowned shared accounts)
      const eligible = res?.accounts?.filter((a) => {
        const isLive = a.status === "active" || a.status === "connected";
        return isLive && (!existing?.metadata?.accountId || existing.metadata.accountId === a.id) &&
          accountGrantedToUser(userId, a.id, owned) && accountBelongsToUser(a, userId, owned);
      });
      if (eligible?.length === 1) {
        activeAccount = eligible[0];
        matchingApp = app;
        break;
      }
    }

    if (activeAccount) {
      await connectUserConnector(userId, toolkit.id, {
        accessToken: `comp_live_${activeAccount.id}`,
        expectedRecord: existing ?? null,
        scopes: extractGrantedScopesFromAccount(activeAccount),
        enabled: existing ? existing.enabled : true,
        metadata: {
          accountId: activeAccount.id,
          accountName: activeAccount.user_info?.name || activeAccount.user_info?.email || activeAccount.user_info?.login || activeAccount.alias || activeAccount.id,
          email: activeAccount.user_info?.email || null,
          synced: true,
          grantEvidence: true,
          toolkitSlug: matchingApp,
          grantedApps: [matchingApp],
          ownershipVerified: true,
        },
      }).catch(() => {});
    }
  }
}

/**
 * Checks connection status against Composio and syncs to local state.
 */
export async function checkConnectorStatus(userId, provider, state) {
  const [record] = await activeDb.select().from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider))).limit(1);
  const attempt = record?.metadata?.authAttempt;
  if (state !== undefined && (!attempt || state !== attempt.attemptId)) return { status: "invalid_state" };
  if (record?.status === "disconnected") return { status: "disconnected" };
  if (attempt && !attempt.pendingAlias && !attempt.connectionId) return { status: "invalid_state" };
  if (!attempt && record && !record.metadata?.accountId && !record.metadata?.id) return { status: "verification_required" };
  if (attempt && !(Date.parse(attempt.expiresAt) > Date.now())) return { status: "attempt_expired" };
  const status = await checkComposioAccountStatus(userId, provider, {
    expectedAccountId: attempt ? (attempt.pendingAlias ? undefined : attempt.connectionId) : record?.metadata?.accountId || record?.metadata?.id,
    expectedAlias: attempt?.pendingAlias,
  });
  if (status.status === "connected" && status.accountId) {
    const saved = await connectUserConnector(userId, provider, {
      expectedRecord: record ?? null,
      accessToken: "comp_live_" + status.accountId,
      scopes: status.scopes || [],
      enabled: record?.status === "connected" ? record.enabled : true,
      metadata: {
        accountId: status.accountId, accountName: status.accountName,
        grantedApps: status.grantedApps || [], missingApps: status.missingApps || [],
        fullyAuthorized: status.fullyAuthorized === true, verifiedAt: new Date().toISOString(),
        ...(status.metadata || {}), ownershipVerified: true, grantEvidence: true,
      },
    });
    if (!saved) return { status: "stale_attempt" };
  }
  return status;
}

/**
 * Lists the connection and enabled state of all connectors for a user.
 */
function findBundleCoveringProvider(map, providerId) {
  const fallbacks = CONNECTOR_BUNDLE_FALLBACKS[providerId] || [];
  for (const bundleId of fallbacks) {
    const bundle = map.get(bundleId);
    if (bundle?.status !== "connected") continue;
    const granted = bundle.metadata?.grantedApps || [];
    const apps = TOOLKIT_METADATA[providerId]?.apps || [providerId];
    if (apps.some((app) => granted.includes(app) || granted.includes(providerId))) {
      return bundle;
    }

  }
  return null;
}

// The account alias the provider generates ("youtube_instep-graip"): an internal reference, never something a person should be shown.
const ALIAS_LIKE = /^[a-z0-9]+_[a-z0-9]+(?:-[a-z0-9]+)+$/i;

/**
 * What the browser is told about a connected account: a name a person recognises, and an email if there is one. Not the provider's raw
 * account record (it carries identifiers and the account's whole profile payload), and not the internal alias.
 * Google's YouTube account carries a channel response instead of a name, so the channel title is used.
 */
export function publicConnectorMetadata(metadata) {
  const source = sanitizeConnectorMetadata(metadata);
  const info = source.user_info && typeof source.user_info === "object" ? source.user_info : {};
  const channelTitle = Array.isArray(info.items) ? info.items[0]?.snippet?.title : null;
  const candidates = [info.name, info.email, info.login, channelTitle, source.email, source.accountName];
  const label = candidates.find((value) => typeof value === "string" && value.trim() && !ALIAS_LIKE.test(value.trim())) || null;
  const email = typeof info.email === "string" ? info.email : typeof source.email === "string" ? source.email : null;
  const out = {};
  if (label) { out.accountName = label.trim().slice(0, 120); out.accountLabel = out.accountName; }
  if (email) out.email = email;
  for (const key of ["grantedApps", "missingApps", "requestedApps", "fullyAuthorized", "scopeVerification", "unavailableFeatures", "linkedViaBundle", "verifiedAt", "needsReconnectAt"]) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

export async function getConnectorsSummary(userId) {
  const records = await activeDb
    .select()
    .from(userConnectors)
    .where(eq(userConnectors.userId, userId));

  const composioConfigured = isComposioConfigured();
  const map = new Map(records.map((r) => [r.provider, r]));
  const owned = await verifiedAccountIds(userId);

  const current = new Set();
  const lookupStates = new Map();
  await Promise.all(records.filter(r => r.status === "connected").map(async record => {
    if (!verifiedWith(userId, record, owned)) return;
    if (!process.env.COMPOSIO_API_KEY?.trim().startsWith("ck_")) {
      const proof = await checkComposioAccountStatus(userId, record.provider, {expectedAccountId:record.metadata.accountId});
      if (proof.status !== "connected") {
        lookupStates.set(record.id, proof.status);
        return;
      }
      record.scopes = proof.scopes;
      record.metadata = { ...record.metadata, grantEvidence: true, scopeVerification: proof.scopeVerification,
        fullyAuthorized: proof.fullyAuthorized, accountName: proof.accountName };
    }
    current.add(record.id);
  }));
  return Object.values(TOOLKIT_METADATA).map((toolkit) => {
    let record = map.get(toolkit.id);
    let linkedViaBundle = null;
    if (!record && toolkit.authType !== "system") {
      const bundle = findBundleCoveringProvider(map, toolkit.id);
      if (bundle) {
        linkedViaBundle = bundle.provider;
        record = {
          ...bundle,
          // Do not invent a separate account row — reuse bundle auth for status only.
          metadata: {
            ...(bundle.metadata || {}),
            linkedViaBundle: bundle.provider,
          },
        };
      }
    }
    const isSystem = toolkit.authType === "system";
    const isConnected = isSystem || record?.status === "connected";
    const isPendingAuth = !isSystem && !linkedViaBundle && record?.status === "pending_auth";
    const isEnabled = isSystem ? true : (isConnected ? Boolean(record?.enabled ?? true) : false);
    const trusted = !isSystem && composioConfigured && isConnected && current.has(record.id);
    if (!trusted) record = record && { ...record, metadata: {}, scopes: [] };
    const grantedApps = record?.metadata?.grantedApps || [];
    const missingApps = record?.metadata?.missingApps || [];
    const scopeVerification = trusted && record.metadata?.grantEvidence === true ? record.metadata.scopeVerification || "unverified" : (isSystem ? "not_applicable" : "unverified");
    const unavailableFeatures = record?.metadata?.unavailableFeatures || [];
    // Real OAuth scopes only — never treat connected app names as granted scopes.
    const scopes = record?.metadata?.grantEvidence === true && Array.isArray(record.scopes)
      ? record.scopes.filter(s => typeof s === "string" && s.length <= 256)
      : [];
    const fullyAuthorized = isSystem
      ? true
      : Boolean(record?.metadata?.grantEvidence && record?.metadata?.fullyAuthorized === true);

    // "expired" is what markConnectorNeedsReconnect records when the provider no longer has a live connection.
    const needsReconnect = !isSystem && !linkedViaBundle && record?.status === "expired";
    let status = isConnected ? "connected" : isPendingAuth ? "pending_auth" : needsReconnect ? "needs_reconnect" : "available";
    let blockerNotice = null;
    // A stored connection that is not verified for this person is not ready to use, and says nothing about whose account it is.
    const unverified = !isSystem && isConnected && !trusted;

    if (!isSystem && !composioConfigured) {
      status = record?.status === "connected" ? "connected" : "configuration_required";
      blockerNotice = "Requires owner configuration.";
    } else if (needsReconnect) {
      blockerNotice = "The sign-in expired or was removed. Reconnect to use it again.";
    } else if (isPendingAuth) {
      blockerNotice = "Waiting for authorization.";
    } else if (isConnected && !fullyAuthorized) {
      if (unavailableFeatures.length) {
        blockerNotice = `Incomplete authorization: ${unavailableFeatures.join(", ")}. Reconnect to grant the missing access.`;
      } else if (missingApps.length) {
        blockerNotice = `Partial access: reconnect to authorize ${missingApps.join(", ")}.`;
      } else if (scopeVerification === "unverified") {
        blockerNotice = "Connected, but granted permissions could not be verified yet. Reconnect if a feature is missing.";
      }
    }

    if (unverified) {
      status = "verification_required";
      blockerNotice = "This connection needs secure verification before it can be used. Reconnect this account to confirm it's yours. Until then, nothing runs on it.";
    }

    const lookup = lookupStates.get(record?.id);
    if (["temporarily_unavailable", "rate_limited", "configuration_required"].includes(lookup)) {
      status = lookup;
      blockerNotice = lookup === "configuration_required" ? "Requires owner configuration." :
        "Account verification is temporarily unavailable. Try again later.";
    } else if (["expired", "account_missing"].includes(lookup)) {
      status = "needs_reconnect";
      blockerNotice = "The sign-in expired or was removed. Reconnect to use it again.";
    }
    const toolPermissions = Object.fromEntries(Object.entries(TOOL_TO_CONNECTOR_MAP)
      .filter(([, id]) => id === toolkit.id)
      .map(([name]) => [name, isSystem ? "system" : restrictedWrite(name) ? "denied" : !trusted ? "unverified" :
        toolPermission(toolkit.id, name, record.scopes, requiresApproval(name))]));
    if (!record?.metadata?.grantEvidence) for (const name of Object.keys(toolPermissions)) {
      if (toolPermissions[name] === "verified") toolPermissions[name] = "unverified";
    }
    return {
      toolPermissions,
      id: toolkit.id,
      name: toolkit.name,
      namespace: toolkit.namespace,
      category: toolkit.category,
      description: toolkit.description,
      apps: toolkit.apps,
      status,
      enabled: unverified ? false : isEnabled,
      configured: isSystem || composioConfigured,
      blockedTools:[...new Set([toolkit.id,...(CONNECTOR_BUNDLE_FALLBACKS[toolkit.id] || [])]
        .flatMap(id=>map.get(id)?.blockedTools || []).filter(name=>TOOL_TO_CONNECTOR_MAP[name]===toolkit.id))],
      catalogVisible: toolkit.catalogVisible !== false,
      scopes,
      grantedApps,
      missingApps,
      fullyAuthorized,
      scopeVerification,
      unavailableFeatures,
      metadata: !trusted ? {} : publicConnectorMetadata({
        ...(record?.metadata || {}), fullyAuthorized, scopeVerification,
        ...(linkedViaBundle ? { linkedViaBundle } : {}),
      }),
      connectedAt: trusted ? record.createdAt : null,
      requiresApprovalForWrites: toolkit.requiresApprovalForWrites,
      writeActions: toolkit.writeActions,
      readActions: toolkit.readActions,
      blockerNotice,
      linkedViaBundle,
    };
  });
}

/**
 * Initiates an OAuth link or connection flow for a connector.
 */
export async function initiateConnectorFlow(userId, provider, { callbackUrl } = {}) {
  const flow = await initiateComposioConnection(userId, provider, { callbackUrl });

  // Bind the attempt to this authenticated user + provider before the user leaves for OAuth.
  if (flow?.attemptId && !flow.connected) {
    const existing = await activeDb
      .select()
      .from(userConnectors)
      .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
      .limit(1);

    const attemptMeta = {
      attemptId: flow.attemptId,
      connectionId: flow.connectionId || null,
      pendingAlias: flow.pendingAlias,
      requestedApps: flow.requestedApps || [],
      callbackUrl: flow.callbackUrl || callbackUrl || null,
      initiatedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      phase: "waiting_for_authorization",
    };

    if (existing.length) {
      // Do not flip a connected account to pending; store attempt alongside current state.
      await activeDb
        .update(userConnectors)
        .set({
          status: existing[0].status === "connected" ? existing[0].status : "pending_auth",
          metadata: { ...(existing[0].metadata || {}), authAttempt: attemptMeta },
          updatedAt: new Date(),
        })
        .where(eq(userConnectors.id, existing[0].id));
    } else {
      await activeDb.insert(userConnectors).values({
        userId,
        provider,
        status: "pending_auth",
        enabled: false,
        scopes: [],
        metadata: { authAttempt: attemptMeta },
        accessToken: null,
      });
    }
  }

  return flow;
}

/**
 * Connects or updates a user connector with valid tokens.
 */
export async function connectUserConnector(userId, provider, { expectedRecord, accessToken, refreshToken, scopes = [], metadata = {}, expiresAt = null, enabled = true }) {
  const existing = await activeDb
    .select()
    .from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
    .limit(1);

  if (expectedRecord !== undefined && (existing[0]?.id !== expectedRecord?.id ||
      existing[0]?.updatedAt?.getTime() !== expectedRecord?.updatedAt?.getTime())) return null;
  if (existing.length) {
    const [updated] = await activeDb
      .update(userConnectors)
      .set({
        status: "connected",
        enabled: enabled ?? true,
        accessToken,
        refreshToken: refreshToken ?? (metadata.accountId === existing[0].metadata?.accountId ? existing[0].refreshToken : null),
        scopes,
        metadata,
        expiresAt,
        updatedAt: new Date(),
      })
      .where(and(eq(userConnectors.id, existing[0].id), eq(userConnectors.updatedAt, existing[0].updatedAt)))
      .returning();
    return updated;
  }

  const [created] = await activeDb
    .insert(userConnectors)
    .values({
      userId,
      provider,
      status: "connected",
      enabled: enabled ?? true,
      accessToken,
      refreshToken,
      scopes,
      metadata,
      expiresAt,
    })
    .returning();
  return created;
}

/**
 * Disconnects and revokes a user connector.
 * Scoped strictly to the authenticated user so other users are never affected.
 */
export async function disconnectUserConnector(userId, provider) {
  const [record] = await activeDb
    .select()
    .from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
    .limit(1);

  let upstreamRevoked = false;
  let upstreamError = null;

  // Only an account this server verified as the person's is revoked upstream. An id that arrived in a request body or an event is never trusted.
  const revokeTarget = record?.metadata?.ownershipVerified === true && (await connectionVerified(userId, record)) ? (record.metadata.accountId || record.metadata.id) : null;
  if (revokeTarget) {
    try {
      const res = await revokeComposioConnection(userId, provider, {
        connectionId: revokeTarget,
      });
      upstreamRevoked = Boolean(res?.success);
      // The account is gone or let go, so it no longer counts as theirs. Reconnecting makes a new account with a new alias.
      if (!upstreamRevoked) upstreamError = "revoke_unconfirmed";
    } catch (err) {
      // Neither the log nor the stored record keeps the provider's text (it can quote the account); the kind of failure is enough.
      const summary = safeErrorSummary(err);
      upstreamError = summary.code || summary.httpStatus ? `revoke_failed:${summary.code ?? summary.httpStatus}` : "revoke_failed";
      console.warn(JSON.stringify({ event: "connector_revoke_failed", provider, ...summary }));
    }
  }

  if (revokeTarget) await releaseOwnedAccount(userId, revokeTarget).catch(() => {});
  const metadataUpdate = {
    disconnectedAt: new Date().toISOString(),
    upstreamRevoked,
    ...(upstreamError ? { upstreamRevocationError: upstreamError } : {}),
  };

  let updated;
  if (record) {
    [updated] = await activeDb
      .update(userConnectors)
      .set({
        status: "disconnected",
        enabled: false,
        accessToken: null,
        refreshToken: null,
        scopes: [],
        expiresAt: null,
        metadata: metadataUpdate,
        updatedAt: new Date(),
      })
      .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
      .returning();
  } else {
    // Record explicit disconnect so background sync never automatically reconnects it
    [updated] = await activeDb
      .insert(userConnectors)
      .values({
        userId,
        provider,
        status: "disconnected",
        enabled: false,
        accessToken: null,
        refreshToken: null,
        scopes: [],
        expiresAt: null,
        metadata: metadataUpdate,
      })
      .returning();
  }

  return {
    ...updated,
    localDisconnected: true,
    upstreamRevoked,
    upstreamError,
  };
}

/**
 * Enables or disables tool-use permission for a connected connector.
 * Keeps authorization state separate from tool-use permission.
 */
export async function setUserConnectorEnabled(userId, provider, enabled) {
  if (!userId) throw new Error("userId is required.");
  const toolkit = TOOLKIT_METADATA[provider];
  if (!toolkit) throw new Error(`Unknown connector provider: ${provider}`);

  if (toolkit.authType === "system") {
    return { provider, status: "connected", enabled: Boolean(enabled) };
  }

  const [record] = await activeDb
    .select()
    .from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
    .limit(1);

  if (!record || record.status !== "connected" || (enabled && !(await connectionVerified(userId, record)))) {
    throw new Error("Cannot enable or disable a disconnected service. Connect the account first.");
  }

  const [updated] = await activeDb
    .update(userConnectors)
    .set({
      enabled: Boolean(enabled),
      updatedAt: new Date(),
    })
    .where(eq(userConnectors.id, record.id))
    .returning();

  return updated;
}

/**
 * Returns true if a connector is authorized and enabled for tool execution.
 */
export async function isConnectorEnabled(userId, provider) {
  if (!userId) return false;
  const toolkit = TOOLKIT_METADATA[provider];
  if (!toolkit) return false;
  if (toolkit.authType === "system") return true;

  return Boolean(await getEnabledConnectorGrant(userId, provider));
}

/**
 * Whether a stored connection is one this person may use: it names a well-formed account, and that account was granted to them (or the key lists
 * accounts per person on the provider's side). A row created some other way, or with no account, is not verified.
 */
export async function connectionVerified(userId, record, owned = null) {
  if (!verifiedWith(userId, record, owned ?? (await verifiedAccountIds(userId)))) return false;
  if (process.env.COMPOSIO_API_KEY?.trim().startsWith("ck_")) return true;
  const proof = await checkComposioAccountStatus(userId, record.provider, { expectedAccountId: record.metadata.accountId });
  return proof.status === "connected" && proof.accountId === record.metadata.accountId;
}

function verifiedWith(userId, record, owned) {
  const ref = record?.metadata?.accountId || record?.metadata?.id || null;
  if (!userId || record?.userId !== userId || typeof ref !== "string" || !ACCOUNT_REF.test(ref)) return false;
  const meta = record.metadata;
  if ([meta.user_id, meta.userId, meta.entity_id, meta.verifiedUserId, meta.metadata?.userId, meta.metadata?.user_id]
      .some(owner => owner != null && owner !== userId)) return false;
  if (meta.verifiedAccountId && meta.verifiedAccountId !== ref) return false;
  if (process.env.COMPOSIO_API_KEY?.trim().startsWith("ck_")) return accountGrantedToUser(userId, ref, owned);
  return isComposioConfigured() && meta.ownershipVerified === true && meta.verifiedUserId === userId &&
    meta.verifiedAccountId === ref;
}

/** The enabled connection exists but is not verified for this person. Used to say so plainly instead of "not connected". */
export async function connectorNeedsVerification(userId, provider) {
  if (!userId) return false;
  const toolkit = TOOLKIT_METADATA[provider];
  if (!toolkit || toolkit.authType === "system") return false;
  const candidates = [provider, ...(CONNECTOR_BUNDLE_FALLBACKS[provider] || [])];
  for (const candidate of candidates) {
    const [record] = await activeDb
      .select()
      .from(userConnectors)
      .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, candidate), eq(userConnectors.status, "connected"), eq(userConnectors.enabled, true)))
      .limit(1);
    if (record && !(await connectionVerified(userId, record))) return true;
  }
  return false;
}

/** The enabled connection row that covers this provider, including a legacy bundle. */
export async function getEnabledConnectorGrant(userId, provider) {
  if (!userId) return null;
  const toolkit = TOOLKIT_METADATA[provider];
  if (!toolkit || toolkit.authType === "system") return null;
  const candidates = [provider, ...(CONNECTOR_BUNDLE_FALLBACKS[provider] || [])];
  const records = await activeDb.select().from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), inArray(userConnectors.provider, candidates)));
  const map = new Map(records.map(record => [record.provider, record]));
  // A disabled, disconnected, or invalid explicit row always shadows a bundle.
  const record = map.get(provider) || findBundleCoveringProvider(map, provider);
  if (record?.status !== "connected" || !record.enabled || !await connectionVerified(userId, record)) return null;
  return record;
}

/** Completed write with the same payload hash — retries must not upload again. */
export async function findCompletedActionByPayloadHash(userId, toolName, payloadHash, { withinMs = null } = {}) {
  const [row] = await activeDb
    .select()
    .from(pendingToolActions)
    .where(and(
      eq(pendingToolActions.userId, userId),
      eq(pendingToolActions.toolName, toolName),
      eq(pendingToolActions.payloadHash, payloadHash),
      eq(pendingToolActions.status, "completed"),
      // A card that was itself only recognised as a repeat did not send anything, so it never extends the protection.
      sql`${pendingToolActions.result} ->> 'deduped' IS NULL`,
      ...(withinMs ? [gt(pendingToolActions.updatedAt, new Date(Date.now() - withinMs))] : []),
    ))
    .limit(1);
  return row || null;
}

/**
 * Retrieves the active access token for a connector, or null if disconnected or disabled.
 */
export async function getConnectorAccessToken(userId, provider) {
  const record = await getEnabledConnectorGrant(userId, provider);
  if (record?.expiresAt && new Date(record.expiresAt) <= new Date()) return null;
  return record?.accessToken || null;
}

/** What to do when the stored token is missing or past its expiry. */
export function decideConnectorRefresh({ hasLiveToken = false, remoteStatus = null } = {}) {
  if (hasLiveToken) return "ok";
  if (remoteStatus === "connected") return "refresh";
  return ["available", "expired", "account_missing"].includes(remoteStatus) ? "reconnect" : "missing";
}

export const reconnectConnectorMessage = (serviceName) => `Reconnect ${serviceName} in Settings -> Connectors`;

/**
 * A stored token that has expired is refreshed when the provider still has a live account.
 * When it does not, the connector is marked so the next reply says to reconnect.
 */
export async function refreshConnectorIfExpired(userId, provider) {
  const token = await getConnectorAccessToken(userId, provider);
  if (token) return { ok: true, token, decision: "ok" };
  const [record] = await activeDb
    .select()
    .from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
    .limit(1);
  let remote = null;
  try {
    if (!record || record.status === "disconnected" || !await connectionVerified(userId, record)) return { ok: false, token: null, decision: "missing" };
    remote = await checkComposioAccountStatus(userId, provider, { expectedAccountId: record.metadata.accountId || record.metadata.id });
  } catch {
    remote = null;
  }
  const decision = decideConnectorRefresh({ hasLiveToken: false, remoteStatus: remote?.status });
  if (decision === "refresh" && record) {
    const nextToken = record.accessToken || (remote?.accountId ? `comp_live_${remote.accountId}` : null);
    if (nextToken) {
      await activeDb.update(userConnectors).set({
        status: "connected",
        enabled: record.enabled !== false,
        accessToken: nextToken,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        metadata: { ...(record.metadata || {}), ...(remote?.accountId ? { accountId: remote.accountId } : {}) },
        updatedAt: new Date(),
      }).where(eq(userConnectors.id, record.id));
      return { ok: true, token: nextToken, decision: "refresh" };
    }
  }
  if (decision === "reconnect" && record && record.status === "connected") await markConnectorNeedsReconnect(userId, provider);
  return { ok: false, token: null, decision: decision === "reconnect" ? "reconnect" : remote?.status && decision === "missing" ? "unavailable" : "missing" };
}

const ACCOUNT_REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,119}$/;

/**
 * The connected account this user's connector was verified against, so a call names it and does not leave the provider to pick one
 * (a re-authorization creates another account at the provider, and the default is not always the one that was verified). Only a
 * connected, enabled connector has one; the value is checked to look like an account reference before it is sent anywhere.
 */
export async function getConnectorAccountId(userId, provider) {
  const record = await getEnabledConnectorGrant(userId, provider);
  return record?.metadata?.accountId || record?.metadata?.id || null;
}

/**
 * The provider no longer has a live connection for this user and service. The connector stops claiming to be connected, so the
 * Extensions page, the next request and the model all say "reconnect" and no further provider call is made for it.
 */
export async function markConnectorNeedsReconnect(userId, provider) {
  const [record] = await activeDb
    .select()
    .from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
    .limit(1);
  if (!record || record.status !== "connected") return false;
  await activeDb
    .update(userConnectors)
    .set({ status: "expired", metadata: { ...(record.metadata || {}), needsReconnectAt: new Date().toISOString() }, updatedAt: new Date() })
    .where(eq(userConnectors.id, record.id));
  return true;
}

/** True when the connector was connected once and the provider has since lost the connection (see markConnectorNeedsReconnect). */
export async function connectorNeedsReconnect(userId, provider) {
  const [record] = await activeDb
    .select({ status: userConnectors.status })
    .from(userConnectors)
    .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
    .limit(1);
  return record?.status === "expired";
}

/**
 * After a read fails for a reason that could be the connection itself, ask the provider whether the user still has a live account for
 * this service. Only a definite "not connected" changes anything; a provider that cannot be asked, or lists the account as active,
 * leaves the connection alone. Returns whether the connection is still believed live.
 */
export async function verifyConnectorAfterFailure(userId, provider) {
  let status;
  try {
    status = await checkComposioAccountStatus(userId, provider, { expectedAccountId: await getConnectorAccountId(userId, provider) });
  } catch {
    return true;
  }
  // "available" is the provider's answer that it listed the user's accounts and none is live. "disconnected" means the lookup itself
  // failed (for example the provider could not be reached), which says nothing about the user's account, so it changes nothing.
  if (["available", "expired", "account_missing"].includes(status?.status)) {
    await markConnectorNeedsReconnect(userId, provider);
    return false;
  }
  return true;
}

export function restrictedWrite(name) {
  return Object.hasOwn(TOOL_TO_CONNECTOR_MAP, name) && requiresApproval(name) &&
    !mappedWrite(TOOL_TO_CONNECTOR_MAP[name], name);
}

const restrictedMessage = "This write is unavailable until its permissions are verified. Nothing was sent.";

/**
 * Creates a pending consequential write action requiring human approval.
 * Enforces cryptographic payload binding, single-use idempotency, and 5-minute TTL.
 */
export async function createPendingAction({ userId, conversationId = null, toolName, actionDescription, payload }) {
  if (restrictedWrite(toolName)) throw new ApprovalRejectedError(restrictedMessage, "write_restricted");
  const connector = TOOL_TO_CONNECTOR_MAP[toolName];
  if (connector && !payload?.accountRef) {
    const grant = await getEnabledConnectorGrant(userId, connector);
    const account = grant?.metadata?.accountId || grant?.metadata?.id;
    if (account) payload = { ...payload, accountRef: accountReference(account) };
  }
  const payloadHash = computePayloadHash(payload);
  const idempotencyKey = `act_${randomUUID()}`;
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 min TTL

  const [action] = await activeDb
    .insert(pendingToolActions)
    .values({
      userId,
      conversationId,
      toolName,
      actionDescription,
      payload,
      payloadHash,
      idempotencyKey,
      status: "pending",
      expiresAt,
    })
    .returning();

  return {
    id: action.id,
    toolName: action.toolName,
    actionDescription: action.actionDescription,
    payload: action.payload,
    payloadHash: action.payloadHash,
    idempotencyKey: action.idempotencyKey,
    status: action.status,
    expiresAt: action.expiresAt,
    ...actionRisk(action.toolName),
  };
}

/** The risk level a card is shown and approved at (tool-risk.js), and for a destructive one the sentence that says what it will do. */
export function actionRisk(toolName) {
  const risk = toolRisk(toolName) === "read" ? "write" : toolRisk(toolName);
  const note = previewNote(toolName);
  return { risk, ...(risk === "destructive" ? { riskReason: destructiveReason(toolName) } : {}), ...(note ? { previewNote: note } : {}) };
}

/** Thrown when an approval arrives without what it must carry; nothing is run. */
export class ApprovalRejectedError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "ApprovalRejectedError";
    this.code = code;
  }
}

/**
 * Lists all pending actions for a user that have not yet expired.
 */
export async function listPendingActions(userId) {
  return activeDb
    .select()
    .from(pendingToolActions)
    .where(and(eq(pendingToolActions.userId, userId), eq(pendingToolActions.status, "pending"), gt(pendingToolActions.expiresAt, new Date())));
}

const TERMINAL_ACTION_STATUSES = new Set(["completed", "failed", "discarded", "expired", "uncertain"]);
const ACTION_STALE_MS = 120_000;
const EMAIL_WRITE_TOOLS = new Set(["gmail_send_email", "draft_email"]);
// Repeat protection for a send covers a short window; the same words sent to the same person later are a new email.
const EMAIL_REPEAT_WINDOW_MS = 10 * 60 * 1000;

function providerFileId(result) {
  return result?.id || result?.documentId || null;
}

function dispatchIsUncertain(error) {
  const name = error?.name || "";
  const message = String(error?.message || "");
  return error?.code === "unconfirmed" || error?.httpStatus >= 500 || name === "AbortError" || name === "TimeoutError" || /timeout|timed out|aborted|network|ECONNRESET|fetch failed/i.test(message);
}

async function readOwnedAction(userId, actionId) {
  const [action] = await activeDb
    .select()
    .from(pendingToolActions)
    .where(and(eq(pendingToolActions.id, actionId), eq(pendingToolActions.userId, userId)))
    .limit(1);
  return action || null;
}

async function writeAction(actionId, values, extraWhere = []) {
  const [row] = await activeDb
    .update(pendingToolActions)
    .set({ ...values, updatedAt: new Date() })
    .where(and(eq(pendingToolActions.id, actionId), ...extraWhere))
    .returning();
  return row || null;
}

/**
 * Writes made by the one worker that holds an action's claim. The condition is part of the UPDATE, so it holds across processes: the row must still be
 * in flight, or have been marked unconfirmed by the abandoned-claim rule (a late honest answer from the provider may then upgrade it). Once a person has
 * settled it, or anything else has moved it on, this writes nothing and returns null.
 */
export function writeClaimed(actionId, values) {
  return writeAction(actionId, values, [or(
    eq(pendingToolActions.status, "in_progress"),
    and(eq(pendingToolActions.status, "uncertain"), sql`${pendingToolActions.result} ->> 'code' = 'claim_abandoned'`),
  )]);
}

/**
 * The lease taken immediately before anything is sent: allowed only while the row is still plainly in flight (not marked unconfirmed, not settled), and it
 * restarts the clock the abandoned-claim rule uses. Returns null when the worker no longer holds the claim, in which case it must send nothing.
 */
export function leaseDispatch(actionId, values) {
  return writeAction(actionId, values, [eq(pendingToolActions.status, "in_progress")]);
}

/** The caller's action, including a terminal failure. Does not execute anything. */
export async function getActionForUser(userId, actionId) {
  const action = await readOwnedAction(userId, actionId);
  if (!action) return null;
  if (action.status === "pending" && new Date(action.expiresAt) <= new Date()) return { ...action, status: "expired" };
  const acknowledged = action.result?.dispatchStatus === "provider_succeeded" || providerFileId(action.result);
  if (action.status === "in_progress" && !acknowledged) {
    const updatedAt = new Date(action.updatedAt || action.createdAt || 0).getTime();
    if (Date.now() - updatedAt > ACTION_STALE_MS) {
      return (await writeAction(actionId, {
        status: "uncertain",
        result: {
          ...(action.result || {}),
          code: "claim_abandoned",
          dispatchStatus: "dispatch_uncertain",
          error: "The request did not report a final result. It was not repeated.",
        },
      }, [eq(pendingToolActions.status, "in_progress")])) || action;
    }
  }
  if (action.status === "in_progress" && acknowledged) {
    return (await writeAction(actionId, {
      status: "completed",
      executedAt: action.executedAt || new Date(),
      result: { ...(action.result || {}), dispatchStatus: "dispatched_succeeded" },
    }, [eq(pendingToolActions.status, "in_progress")])) || action;
  }
  return action;
}

let completedPersistFailures = 0;

/** Test seam: the provider result is stored, then the completed write fails once. */
export function failNextCompletedPersistForTest() {
  completedPersistFailures += 1;
}

/**
 * Takes the exclusive right to dispatch an approved action. Two things are prevented here, under a lock keyed on the user, the tool and the payload
 * (which names the artifact, its checksum, the connected account and the destination):
 *  - the same card running twice, and
 *  - two different cards for the same operation (asked for twice) both being in flight.
 * A twin that is in flight blocks this action however long it has been running, and a twin that did not report back (uncertain) blocks it until a
 * person reconciles it. A claim that has outlived any bounded upload is turned into "uncertain" rather than becoming free to repeat, because the
 * provider cannot tell us whether a call that never reported back reached Drive. Returns { row } when claimed, { row: null } when this action was
 * not pending, or { row: null, blockedBy: "in_progress" | "uncertain" }.
 */
export async function claimActionForDispatch(userId, action) {
  const lockKey = `${userId}:${action.toolName}:${action.payloadHash}`;
  const twinWhere = and(
    eq(pendingToolActions.userId, userId),
    eq(pendingToolActions.toolName, action.toolName),
    eq(pendingToolActions.payloadHash, action.payloadHash),
    ne(pendingToolActions.id, action.id),
  );
  return activeDb.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
    await tx
      .update(pendingToolActions)
      .set({
        status: "uncertain",
        result: { dispatchStatus: "dispatch_uncertain", code: "claim_abandoned", error: "The request did not report a final result. It was not repeated." },
        updatedAt: new Date(),
      })
      .where(and(twinWhere, eq(pendingToolActions.status, "in_progress"), lt(pendingToolActions.updatedAt, new Date(Date.now() - ACTION_STALE_MS))));
    const [twin] = await tx
      .select({ status: pendingToolActions.status })
      .from(pendingToolActions)
      .where(and(twinWhere, inArray(pendingToolActions.status, ["in_progress", "uncertain"])))
      .orderBy(pendingToolActions.createdAt)
      .limit(1);
    if (twin) return { row: null, blockedBy: twin.status };
    const [row] = await tx
      .update(pendingToolActions)
      .set({ status: "in_progress", updatedAt: new Date() })
      .where(and(eq(pendingToolActions.id, action.id), eq(pendingToolActions.userId, userId), eq(pendingToolActions.status, "pending")))
      .returning();
    return { row: row ?? null };
  });
}

/**
 * Settles an upload whose result was never confirmed, by the person's own word after checking their Drive. "uploaded" records it as done (so a
 * repeat is recognised and not sent); "not_uploaded" records that nothing arrived, which lets the file be sent again. Only an uncertain action can be
 * settled this way, and only by its owner.
 */
export async function reconcileUncertainAction(userId, actionId, outcome) {
  const action = await readOwnedAction(userId, actionId);
  if (!action) throw new Error("Action not found or unauthorized.");
  if (outcome !== "uploaded" && outcome !== "not_uploaded") throw new Error("Say whether the file is in Drive: uploaded or not_uploaded.");
  if (action.status !== "uncertain") throw new Error(`Only an upload that did not report back can be settled this way (this one is ${action.status}).`);
  // What is recorded is the person's own declaration, not something Drive confirmed, and it says so. No link or file content is kept.
  const record = { reconciled: outcome, reconciledAt: new Date().toISOString(), reconciledBy: "owner", providerVerified: false };
  const settled = outcome === "uploaded"
    ? { status: "completed", executedAt: action.executedAt || new Date(), result: { ...(action.result || {}), ...record, dispatchStatus: "user_reported_uploaded" } }
    : { status: "failed", result: { ...(action.result || {}), ...record, code: "reconciled_not_uploaded", dispatchStatus: "user_reported_not_uploaded", error: "You told us this file did not reach Drive. Nothing was sent again." } };
  // One atomic transition: of any number of simultaneous settlements, exactly one is applied.
  const applied = await writeAction(actionId, settled, [eq(pendingToolActions.status, "uncertain"), eq(pendingToolActions.userId, userId)]);
  if (!applied) {
    const now = await readOwnedAction(userId, actionId);
    throw new Error(`This upload was already settled (${now?.status ?? "unknown"}), so nothing was changed.`);
  }
  return applied;
}

// The chat handler and every auxiliary lookup pass through this check, even
// when a page of results or a file handoff took time after initial selection.
async function assertDispatchGrant(userId, name, accountId) {
  const provider = TOOL_TO_CONNECTOR_MAP[name];
  const grant = provider && await getEnabledConnectorGrant(userId, provider);
  if (!grant || !accountId || accountId !== (grant.metadata.accountId || grant.metadata.id) ||
      await toolBlocked(userId, name)) {
    throw Object.assign(new Error("The account or permission changed. Nothing was sent."), { code: "account_not_authorized" });
  }
}

export async function executeConnectorRead(options) {
  const { userId, toolSlug, connectedAccountId } = options;
  // Internal lookups inherit the corresponding user control. No mutation
  // slug can be supplied by a model through this read-only entry point.
  const name = new Map([
    ["GOOGLEDRIVE_FIND_FOLDER", "google_drive_search"],
    [BRANCH_READ_SLUG, "stage_commit_edit"],
    [REPOSITORY_READ_SLUG, "github_get_repo"],
  ]).get(toolSlug);
  if (!name && (!Object.hasOwn(TOOL_TO_CONNECTOR_MAP, toolSlug) || requiresApproval(toolSlug))) {
    throw Object.assign(new Error("This operation is not an authorized read."), { code: "tool_unavailable" });
  }
  await assertDispatchGrant(userId, name || toolSlug, connectedAccountId);
  return executeComposioTool(options);
}

/**
 * Approves and executes a pending action after verifying payload hash and session authority.
 * A repeated call returns the current state and does not upload again.
 */
export async function approveAndExecuteAction(userId, actionId, expectedPayloadHash = null, { confirmDestructive = false } = {}) {
  const action = await readOwnedAction(userId, actionId);

  if (!action) {
    throw new Error("Action not found or unauthorized.");
  }

  if (TERMINAL_ACTION_STATUSES.has(action.status)) return action;

  if (action.status === "in_progress") {
    return getActionForUser(userId, actionId);
  }

  if (action.status !== "pending") {
    throw new Error(`Action is already ${action.status}.`);
  }

  if (new Date(action.expiresAt) <= new Date()) {
    return (await writeAction(actionId, {
      status: "expired",
      result: { error: "This approval expired before it was executed.", dispatchStatus: "pre_dispatch_failure" },
    }, [eq(pendingToolActions.status, "pending")])) || readOwnedAction(userId, actionId);
  }

  if (restrictedWrite(action.toolName)) {
    // Retire pre-release cards without acquiring a dispatch lease or changing terminal receipts.
    const retired = await writeAction(actionId, {
      status: "failed",
      result: { code: "write_restricted", error: restrictedMessage, dispatchStatus: "pre_dispatch_failure" },
    }, [eq(pendingToolActions.status, "pending"), eq(pendingToolActions.userId, userId)]);
    if (!retired) return readOwnedAction(userId, actionId);
    throw new ApprovalRejectedError(restrictedMessage, "write_restricted");
  }
  if (await toolBlocked(userId,action.toolName)) {
    throw new ApprovalRejectedError("This action is turned off in Extensions. Nothing was sent.", "tool_disabled");
  }
  // An approval names the exact card it approves: the hash of the whole payload the card showed. Without it nothing runs, so an approval can
  // never be applied to a card the person did not see.
  if (typeof expectedPayloadHash !== "string" || !expectedPayloadHash) {
    throw new ApprovalRejectedError("This approval didn't say which card it was for, so nothing was run. Open the card and approve it again.", "payload_hash_required");
  }
  // Exact payload binding, at every depth (payload-hash.js): the stored payload still hashes to what was stored and to what the card showed.
  const currentHash = computePayloadHash(action.payload);
  if (currentHash !== action.payloadHash || expectedPayloadHash !== action.payloadHash) {
    throw new Error("Action payload mismatch or approval has been tampered with.");
  }
  // A destructive action (it sends to other people, deletes, moves money or changes permissions) runs only on its own card's explicit
  // confirmation, every time. Nothing approves one in bulk or by default.
  if (actionRisk(action.toolName).risk === "destructive" && confirmDestructive !== true) {
    throw new ApprovalRejectedError("This action sends or deletes something, so it needs its own confirmation on the card. Nothing was run.", "destructive_confirmation_required");
  }

  const claim = await claimActionForDispatch(userId, action);
  if (claim.blockedBy) {
    throw new Error(claim.blockedBy === "uncertain"
      ? "An earlier upload of this file did not report back, so it is not known whether it reached Drive, and nothing more was sent. Check your Drive for it, then mark it as uploaded or not uploaded and ask again."
      : "This file is already being uploaded from another approval, so nothing more was sent. Check your Drive in a moment.");
  }
  const claimed = claim.row;
  if (!claimed) {
    return (await getActionForUser(userId, actionId)) || action;
  }

  // Verify that the owning connector (or a covering legacy bundle) is not
  // explicitly disabled. Missing connectors still proceed so unconfigured
  // environments fail with an honest configuration error (never synthetic success).
  const { toolName, payload } = action;
  const connectorId = TOOL_TO_CONNECTOR_MAP[toolName];
  if (!connectorId || !isApprovalGatedTool(toolName)) {
    await writeClaimed(actionId, {status:"failed", result:{code:"tool_unavailable",dispatchStatus:"pre_dispatch_failure"}});
    throw new Error("This operation is unavailable. Nothing was sent.");
  }
  if (connectorId) {
    const providerCandidates = [connectorId, ...(CONNECTOR_BUNDLE_FALLBACKS[connectorId] || [])];
    for (const provider of providerCandidates) {
      const [record] = await activeDb
        .select()
        .from(userConnectors)
        .where(and(eq(userConnectors.userId, userId), eq(userConnectors.provider, provider)))
        .limit(1);
      if (record?.status === "connected" && record.enabled === false) {
        const label = TOOLKIT_METADATA[connectorId]?.name || TOOLKIT_METADATA[provider]?.name || connectorId;
        await writeClaimed(actionId, {
          status: "failed",
          result: {
            error: `${label} is disabled by user.`,
            dispatchStatus: "pre_dispatch_failure",
            failedAt: new Date().toISOString(),
          },
        });
        throw new Error(`Execution blocked: ${label} is disabled by user.`);
      }
    }
  }

  // Turned off by the operator since the card was made (kill-switch.js): nothing is sent, and the card says why.
  const turnedOff = await killSwitchBlock({ connectorId, toolNames: [toolName], label: TOOLKIT_METADATA[connectorId]?.name || "This connector" });
  if (turnedOff) {
    await writeClaimed(actionId, { status: "failed", result: { code: turnedOff.code, error: turnedOff.message, dispatchStatus: "pre_dispatch_failure" } });
    throw Object.assign(new Error(turnedOff.message), { code: turnedOff.code });
  }

  let driveAccountId = null;
  let artifactUpload = null;
  if (toolName === "google_drive_upload_file") {
    const grant = await getEnabledConnectorGrant(userId, "googledrive");
    driveAccountId = grant?.metadata?.accountId || grant?.metadata?.id || null;
    if (!driveAccountId || !payload.accountRef || payload.accountRef !== accountReference(driveAccountId)) {
      const error = "The connected Google Drive account changed since this was prepared, so nothing was uploaded. Ask again if you still want it uploaded.";
      await writeClaimed(actionId, { status: "failed", result: { code: "account_changed", error, dispatchStatus: "pre_dispatch_failure" } });
      throw new Error(error);
    }
    const scope = driveWriteAllowedByScopes(grant?.scopes || []);
    if (!scope.ok) {
      const error = "Google Drive is connected with read-only access. Reconnect it to allow creating files.";
      await writeClaimed(actionId, {
        status: "failed",
        result: { code: "insufficient_scope", error, dispatchStatus: "pre_dispatch_failure" },
      });
      throw new Error(error);
    }
    if (payload?.attachmentId) {
      // A file this conversation made: the approval is bound to its exact bytes, and the destination was resolved before it was shown.
      if (payload.folderId && !isDriveFolderId(payload.folderId)) {
        const error = "The destination folder could not be confirmed, so nothing was uploaded.";
        await writeClaimed(actionId, { status: "failed", result: { code: "folder_unresolved", error, dispatchStatus: "pre_dispatch_failure" } });
        throw new Error(error);
      }
      const loaded = await loadArtifactForUpload(userId, payload.attachmentId, { expectedSha256: payload.sha256, executor: activeDb });
      if (!loaded.ok) {
        await writeClaimed(actionId, { status: "failed", result: { code: loaded.code, error: loaded.message, dispatchStatus: "pre_dispatch_failure" } });
        throw new Error(loaded.message);
      }
      artifactUpload = loaded;
    } else if (driveFolderNeedsResolution(payload)) {
      const error = "That destination is a folder name, not a Drive folder id, so nothing was uploaded.";
      await writeClaimed(actionId, {
        status: "failed",
        result: { code: "folder_unresolved", error, dispatchStatus: "pre_dispatch_failure" },
      });
      throw new Error(error);
    }
  }

  let pinnedAccountId = driveAccountId;
  if (!pinnedAccountId && connectorId) {
    const grant = await getEnabledConnectorGrant(userId, connectorId);
    pinnedAccountId = grant?.metadata?.accountId || grant?.metadata?.id || null;
    if ((isComposioConfigured() && (!payload.accountRef || !pinnedAccountId || accountReference(pinnedAccountId) !== payload.accountRef)) ||
        (toolName === "outlook_send_mail" && (!payload.accountRef || !outlookScopeAllows(grant?.scopes, true)))) {
      const error = !pinnedAccountId && !payload.accountRef ? "Account not connected. Nothing was sent." :
        "The connected " + (TOOLKIT_METADATA[connectorId]?.name || connectorId) + " account changed or lost permission, so nothing was sent. Prepare a new approval.";
      await writeClaimed(actionId, { status: "failed", result: { code: "account_changed", error, dispatchStatus: "pre_dispatch_failure" } });
      throw new Error(error);
    }
  }

  // A previous approval of the same payload already uploaded. Do not dispatch again.
  const prior = await findCompletedActionByPayloadHash(userId, toolName, action.payloadHash, (EMAIL_WRITE_TOOLS.has(toolName) || toolName === "outlook_send_mail") ? { withinMs: EMAIL_REPEAT_WINDOW_MS } : {});
  if (prior?.result) {
    await activeDb
      .update(pendingToolActions)
      .set({
        status: "completed",
        executedAt: prior.executedAt || new Date(),
        result: { ...(prior.result || {}), deduped: true },
        updatedAt: new Date(),
      })
      .where(eq(pendingToolActions.id, actionId));
    return { ...prior, deduped: true, id: actionId };
  }

  // What is actually sent. A text format is created from its text; any other format is handed to the connection service first, and the
  // tool is given the key it returns. A failure here is before anything touches the person's Drive, so it is reported as exactly that.
  let dispatchSlug = toolName;
  let dispatchParameters = { ...payload };
  delete dispatchParameters.accountRef;
  if (toolName === "notion_append_block_children") {
    dispatchSlug = "NOTION_ADD_MULTIPLE_PAGE_CONTENT";
    dispatchParameters = { parent_block_id: payload.parent_block_id, content_blocks: [{ block_property: "paragraph", content: payload.content }] };
  }
  if (toolName === "onedrive_upload_file") {
    dispatchSlug = "ONE_DRIVE_ONEDRIVE_UPLOAD_FILE";
    const mimetype = "text/plain";
    try {
      const { s3key } = await uploadComposioFile({ toolkit: "one_drive", tool: dispatchSlug, filename: payload.fileName, mimetype, buffer: Buffer.from(payload.content, "utf8") });
      dispatchParameters = { file: { name: payload.fileName, mimetype, s3key }, conflict_behavior: "fail" };
    } catch {
      const error = "Could not prepare the text file. No OneDrive upload was attempted.";
      await writeClaimed(actionId, { status: "failed", result: { error, code: "file_transfer_failed", dispatchStatus: "pre_dispatch_failure" } });
      throw new Error(error);
    }
  }
  if (artifactUpload) {
    const { record, buffer } = artifactUpload;
    if (isTextArtifact(record.mimeType)) {
      dispatchParameters = { fileName: payload.fileName, content: buffer.toString("utf8"), mimeType: record.mimeType, ...(payload.folderId ? { parent_id: payload.folderId } : { folderName: "My Drive" }) };
    } else {
      try {
        const handed = await uploadComposioFile({ toolkit: "googledrive", tool: "GOOGLEDRIVE_UPLOAD_FILE", filename: payload.fileName, mimetype: record.mimeType, buffer });
        dispatchSlug = "GOOGLEDRIVE_UPLOAD_FILE";
        dispatchParameters = {
          file_to_upload: { name: payload.fileName, mimetype: record.mimeType, s3key: handed.s3key },
          ...(payload.folderId ? { folder_to_upload_to: payload.folderId } : {}),
        };
      } catch (err) {
        const error = "I couldn't hand the file over to Google Drive, so nothing was uploaded. Nothing was created and nothing will be retried on its own.";
        await writeClaimed(actionId, {
          status: "failed",
          result: { code: err?.code || "file_transfer_failed", error, httpStatus: err?.httpStatus ?? null, dispatchStatus: "pre_dispatch_failure", failedAt: new Date().toISOString() },
        });
        throw new Error(error);
      }
    }
  }

  // Execute external mutation via verified tool adapter (requires configured credentials)
  let result = null;
  let dispatchStarted = false;

  // The lease: nothing is sent unless this worker still holds the claim at this moment (in flight, not marked unconfirmed, not settled). The write also
  // restarts the clock the abandoned-claim rule uses, so the time left for the call to finish is the whole window.
  const leased = await leaseDispatch(actionId, {
    result: {
      dispatchStatus: "dispatch_started",
      accountId: pinnedAccountId ? accountReference(pinnedAccountId) : null,
      idempotencyKey: action.idempotencyKey,
    },
  });
  if (!leased) {
    console.warn(JSON.stringify({ event: "action_dispatch_fenced", actionId }));
    throw new Error("This upload was no longer waiting for its turn when it was about to be sent, so nothing was sent.");
  }

  // Every write names the account it was verified against. Drive already did; the others left the provider to choose its default, which
  // is not always the account that was connected (a re-authorization creates another one at the provider).


  // A commit goes only to the branch its card names (src/connectors/github-branch.js). The provider falls back to the default branch when the
  // branch is missing, so the branch is checked here, created first only when the card said it would be, and confirmed; otherwise nothing is
  // committed. The commit then names owner, repo and branch explicitly.
  if (toolName === "stage_commit_edit") {
    const target = parseRepository(payload?.repo, payload?.owner);
    const execute = async (slug, parameters) => {
      await assertDispatchGrant(userId, toolName, pinnedAccountId);
      const exec = await executeComposioTool({ userId, toolSlug: slug, parameters, connectedAccountId: pinnedAccountId });
      return exec?.data ?? exec;
    };
    const ready = target
      ? await ensureCommitBranch(execute, { ...target, branch: String(payload?.branch ?? "").trim(), createBranch: payload?.createBranch === true, baseBranch: payload?.baseBranch ?? null })
      : { ok: false, created: false, code: "repository_invalid", message: "The repository is not in owner/name form, so nothing was committed." };
    if (!ready.ok) {
      await writeClaimed(actionId, {
        status: "failed",
        result: { error: ready.message, code: ready.code, branchCreated: ready.created === true, dispatchStatus: "pre_dispatch_failure", failedAt: new Date().toISOString() },
      });
      throw new Error(ready.message);
    }
    dispatchParameters = {
      owner: target.owner,
      repo: target.repo,
      branch: String(payload.branch).trim(),
      path: payload.path,
      content: payload.content,
      message: payload.message,
    };
  }

  try {
    if (isComposioConfigured()) await assertDispatchGrant(userId, toolName, pinnedAccountId);
    dispatchStarted = true;
    const execResponse = await executeComposioTool({
      userId,
      toolSlug: dispatchSlug,
      parameters: dispatchParameters,
      connectedAccountId: pinnedAccountId,
    });
    const data = execResponse.data;
    result = { ...(Array.isArray(data) ? { data } : typeof data === "object" ? data : {}),
      logId: execResponse.logId || null };
  } catch (err) {
    if (err.code === "unconfirmed" && (EMAIL_WRITE_TOOLS.has(toolName) || ["google_drive_upload_file", "onedrive_upload_file"].includes(toolName))) {
      result = { logId: err.logId || null };
    } else {
      const uncertain = dispatchIsUncertain(err);
      const serviceName = TOOLKIT_METADATA[connectorId]?.name || connectorId;
      const mapped = mapConnectorError(err, { service: serviceName, toolName });
      await writeClaimed(actionId, {
        status: uncertain ? "uncertain" : "failed",
        result: {
          error: mapped.message,
          code: mapped.code || (uncertain ? "dispatch_uncertain" : "provider_rejected"),
          logId: err.logId || null,
          dispatchStatus: uncertain ? "dispatch_uncertain" : (dispatchStarted && mapped.code !== "tool_unavailable" ? "dispatch_failed" : "pre_dispatch_failure"),
          accountId: pinnedAccountId ? accountReference(pinnedAccountId) : null,
          failedAt: new Date().toISOString(),
        },
      });
      throw new Error(`External execution failed: ${mapped.message}`);
    }
  }

  // A Drive upload is only reported as done when Drive names the file it made. An answer without one is not a confirmation: the file may or
  // may not exist, so it is recorded as unconfirmed and never retried on its own.
  if (toolName === "onedrive_upload_file" && !providerFileId(result)) {
    await writeClaimed(actionId, { status: "uncertain", result: { error: "Check OneDrive before uploading again.", code: "unconfirmed", dispatchStatus: "dispatch_uncertain" } });
    return getActionForUser(userId, actionId);
  }
  if (toolName === "google_drive_upload_file" && !providerFileId(result)) {
    const error = "Google Drive answered but did not confirm a file, so I can't say the upload happened. Check your Drive before asking again.";
    await writeClaimed(actionId, {
      status: "uncertain",
      result: { code: "unconfirmed", error, logId: result?.logId || null, dispatchStatus: "dispatch_uncertain", accountId: pinnedAccountId ? accountReference(pinnedAccountId) : null, failedAt: new Date().toISOString() },
    });
    return getActionForUser(userId, actionId);
  }

  // A send or a draft is only reported as done when Gmail names the message or draft it made. An answer without one is not a confirmation, and it is
  // never retried on its own.
  if (EMAIL_WRITE_TOOLS.has(toolName) && !providerFileId(result)) {
    const error = toolName === "gmail_send_email"
      ? "Gmail answered but did not confirm a sent message, so I can't say the email was sent. Check your Sent folder before asking again."
      : "Gmail answered but did not confirm a draft, so I can't say it was saved. Check your Drafts before asking again.";
    await writeClaimed(actionId, {
      status: "uncertain",
      result: { code: "unconfirmed", error, logId: result?.logId || null, dispatchStatus: "dispatch_uncertain", failedAt: new Date().toISOString() },
    });
    return getActionForUser(userId, actionId);
  }

  if (!writeEvidence(result)) {
    await writeClaimed(actionId, {status:"uncertain", result:{
      code:"unconfirmed", dispatchStatus:"dispatch_uncertain", logId:result?.logId || null,
      accountId: pinnedAccountId ? accountReference(pinnedAccountId) : null,
      error:"The provider did not confirm the action. Check the service before trying again.",
    }});
    return getActionForUser(userId, actionId);
  }

  const providerResult = {
    ...resultMetadata(result),
    executionState: toolName === "outlook_send_mail" || /^(202|accepted|queued|pending)$/i.test(result?.statusCode ?? result?.status)
      ? "provider_accepted" : "completed",
    dispatchStatus: "provider_succeeded",
    logId: result?.logId || null,
    accountId: pinnedAccountId ? accountReference(pinnedAccountId) : null,
  };
  // Persist the provider file before the completed flag. A crash after this
  // point can be finished locally without uploading again.
  await writeClaimed(actionId, { result: providerResult });
  if (completedPersistFailures > 0) {
    completedPersistFailures -= 1;
    return getActionForUser(userId, actionId);
  }

  const completed = await writeClaimed(actionId, {
    status: "completed",
    executedAt: new Date(),
    result: { ...providerResult, dispatchStatus: "dispatched_succeeded" },
  });
  if (!completed) {
    // Something else settled this action first (a person reconciled it). Their record stands; this late answer does not overwrite it.
    console.warn(JSON.stringify({ event: "action_result_after_settlement", actionId }));
    return (await getActionForUser(userId, actionId)) || providerResult;
  }
  return completed;
}

/**
 * Discards a pending action when the user declines approval.
 */
export async function discardAction(userId, actionId) {
  const [action] = await activeDb
    .select()
    .from(pendingToolActions)
    .where(and(eq(pendingToolActions.id, actionId), eq(pendingToolActions.userId, userId)))
    .limit(1);

  if (!action) throw new Error("Action not found or unauthorized.");
  if (action.status !== "pending") return action;

  const [discarded] = await activeDb
    .update(pendingToolActions)
    .set({
      status: "discarded",
      result: { summary: "Action declined by user." },
      updatedAt: new Date(),
    })
    .where(and(eq(pendingToolActions.id, actionId), eq(pendingToolActions.userId, userId), eq(pendingToolActions.status, "pending")))
    .returning();

  return discarded || readOwnedAction(userId, actionId);
}

// Treat alternative chat names for the same provider operation as one permission.
export const READ_TOOL_ALIASES = Object.freeze({
  find_repository: "github_search_code",
  read_file_contents: "github_get_file",
  search_emails: "gmail_list_messages",
  read_email: "gmail_get_message",
  list_calendar_events: "google_calendar_list_events",
  read_google_doc: "google_docs_get_document",
});
function permissionNames(name) {
  const operation = key => TOOL_SLUG_MAP[READ_TOOL_ALIASES[key] || key] || READ_TOOL_ALIASES[key] || key;
  return Object.keys(TOOL_TO_CONNECTOR_MAP).filter(key =>
    TOOL_TO_CONNECTOR_MAP[key] === TOOL_TO_CONNECTOR_MAP[name] && operation(key) === operation(name));
}

// A local restriction can only narrow the provider grant. Keep it separate from
// refreshed OAuth metadata and apply it to both direct and bundled accounts.
export async function toolBlocked(userId, name) {
  if (restrictedWrite(name)) return true;
  if (name === "googledrive_upload_artifact") name = "google_drive_upload_file";
  if (!Object.hasOwn(TOOL_TO_CONNECTOR_MAP, name)) return false;
  const id = TOOL_TO_CONNECTOR_MAP[name];
  if (!id || !userId || TOOLKIT_METADATA[id]?.authType === "system") return false;
  const rows = await activeDb.select({blocked:userConnectors.blockedTools, scopes:userConnectors.scopes, enabled:userConnectors.enabled}).from(userConnectors)
    .where(and(eq(userConnectors.userId,userId),inArray(userConnectors.provider,[id,...(CONNECTOR_BUNDLE_FALLBACKS[id] || [])])));
  return rows.some(row=>row.blocked?.includes(name) || (row.enabled && toolPermission(id, name, row.scopes, requiresApproval(name)) === "denied"));
}

export async function setToolAccess(userId, provider, name, enabled) {
  if (!userId || !Object.hasOwn(TOOL_TO_CONNECTOR_MAP,name) || TOOL_TO_CONNECTOR_MAP[name] !== provider ||
      TOOLKIT_METADATA[provider]?.authType==="system" || typeof enabled!=="boolean") return false;
  if (enabled && restrictedWrite(name)) return false;
  const candidates = [provider,...(CONNECTOR_BUNDLE_FALLBACKS[provider] || [])];
  const names = permissionNames(name);
  const remaining = sql`(${userConnectors.blockedTools} - ARRAY[${sql.join(names.map(key => sql`${key}::text`), sql`, `)}])`;
  const rows = await activeDb.update(userConnectors).set({
    blockedTools: enabled ? remaining : sql`${remaining} || ${JSON.stringify(names)}::jsonb`,
    updatedAt:new Date(),
  }).where(and(eq(userConnectors.userId,userId),inArray(userConnectors.provider,candidates)))
    .returning({id:userConnectors.id});
  return rows.length > 0 ? names : false;
}
