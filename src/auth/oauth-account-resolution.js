/**
 * Shared lookup semantics for Better Auth account keys: match by providerId + accountId
 * (optionally issuer when present). Production PostgreSQL + Better Auth already use this
 * contract internally; this helper documents it for tests and in-memory stubs — not a
 * separate production OAuth adapter hook.
 */

export function matchOAuthAccountRecord(accounts, { providerId, accountId, issuer } = {}) {
  const id = accountId == null ? "" : String(accountId);
  if (!id) return null;
  const normProvider = providerId == null ? "" : String(providerId).toLowerCase();
  return (
    accounts.find((row) => {
      if (String(row.accountId) !== id) return false;
      if (normProvider && String(row.providerId ?? "").toLowerCase() === normProvider) return true;
      if (issuer && row.issuer === issuer) return true;
      return false;
    }) ?? null
  );
}