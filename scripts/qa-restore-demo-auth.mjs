// Local Auth is volatile; preserve the existing demonstration's Firestore identity.
Object.assign(process.env, { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });
const { initializeApp } = await import('firebase-admin/app');
const { getAuth } = await import('firebase-admin/auth');
const { getFirestore } = await import('firebase-admin/firestore');
const app = initializeApp({ projectId: 'demo-altum-qa-lab' }, 'restore-local-demo');
const db = getFirestore(app), auth = getAuth(app), email = 'demo@cyprian.local';
const rows = await db.collection('users').where('email', '==', email).get();
if (rows.size !== 1 || rows.docs[0].get('tenantId') !== 'qa-cyprian-experience') throw new Error('Local demo identity is missing or ambiguous');
const uid = rows.docs[0].id;
try { await auth.getUser(uid); }
catch (error) {
  if (error.code !== 'auth/user-not-found') throw error;
  await auth.createUser({ uid, email, password: 'CyprianLocal2026!', emailVerified: true, displayName: 'Demonstração Cyprian' });
}
console.log('Existing local demonstration account is available.');
await db.terminate();
