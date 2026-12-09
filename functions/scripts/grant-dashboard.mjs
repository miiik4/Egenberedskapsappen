// Gives one person access to the download dashboard (apps/dashboard), or takes it away.
//
//   node scripts/grant-dashboard.mjs <project> <email>            gives access
//   node scripts/grant-dashboard.mjs <project> <email> --revoke   takes it away
//
// Creates the user if they haven't signed in yet, so the claim is there on their first sign-in.
// Firestore rules let only users with the downloadsDashboard claim read `downloads`.
// Needs Google application default credentials for an account with access to the project:
//   gcloud auth application-default login
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const [project, email, flag] = process.argv.slice(2);
if (!project || !email || (flag && flag !== '--revoke')) {
  console.error('Usage: node scripts/grant-dashboard.mjs <project> <email> [--revoke]');
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: project });
const auth = getAuth();
const user = await auth.getUserByEmail(email).catch((e) => {
  if (e.code !== 'auth/user-not-found') throw e;
  return auth.createUser({ email, emailVerified: true });
});
const claims = { ...user.customClaims };
if (flag === '--revoke') delete claims.downloadsDashboard;
else claims.downloadsDashboard = true;
await auth.setCustomUserClaims(user.uid, claims);
// Ends sessions that still carry the old claim.
if (flag === '--revoke') await auth.revokeRefreshTokens(user.uid);
console.log(`${flag === '--revoke' ? 'Revoked' : 'Granted'} dashboard access for ${email} in ${project}.`);
