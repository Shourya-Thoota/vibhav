// Creates local test accounts in the throwaway sandbox database: email verified, current Terms and Privacy Policy accepted, so each can
// sign in with a password and reach checkout. Run through sandbox.sh (which loads sandbox.env and never the repository's .env).
// The passwords are random and printed once; the accounts exist only in this machine's sandbox database.
//   scripts/paypal-sandbox/sandbox.sh seed [count]
import { randomBytes } from "node:crypto";
import { assertIsolated } from "./guard.mjs";

assertIsolated(process.env, { needPayPal: false });
const { auth } = await import("../../src/auth.js");
const { db, pool } = await import("../../src/db/client.js");
const { sql } = await import("drizzle-orm");
const { createLocalAccountIssuer } = await import("@better-auth/core/db");
const { TERMS_VERSION, PRIVACY_VERSION } = await import("../../frontend/src/legal-versions.js");

const count = Math.min(Number(process.argv[2] ?? 4) || 4, 20);
const context = await auth.$context;
try {
  console.log("Local sandbox accounts (sign in at the local app with email and password):\n");
  for (let i = 1; i <= count; i += 1) {
    const email = `buyer${i}@paypal-sandbox.invalid`;
    const password = randomBytes(12).toString("base64url");
    // Through Better Auth's own adapter, so every column it and its plugins manage is filled as a real sign-up would fill it.
    const existing = await context.internalAdapter.findUserByEmail(email);
    if (existing) await context.internalAdapter.deleteUser(existing.user.id);
    const user = await context.internalAdapter.createUser({ email, name: `Sandbox Buyer ${i}`, emailVerified: true });
    const id = user.id;
    await context.internalAdapter.linkAccount({ userId: id, providerId: "credential", issuer: createLocalAccountIssuer("credential"), accountId: id, password: await context.password.hash(password) });
    await db.execute(sql`insert into account_agreements (user_id, terms_version, privacy_version, accepted_at, age_check, age_checked_at)
      values (${id}, ${TERMS_VERSION}, ${PRIVACY_VERSION}, now(), '16_plus', now())
      on conflict (user_id) do update set terms_version = excluded.terms_version, privacy_version = excluded.privacy_version, accepted_at = now()`);
    console.log(`  ${email}  ${password}`);
  }
} finally {
  await pool.end();
}
