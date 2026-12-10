if (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== "demo-cyprian-release-c3e8ddb" ||
    process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8181" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9191" ||
    process.env.FIREBASE_STORAGE_EMULATOR_HOST !== "127.0.0.1:9291" ||
    process.env.CRON_SECRET !== "" || process.env.COMMERCIAL_OS_JOBS_TOKEN !== "") {
  throw new Error("O ensaio de recuperação exige os emuladores isolados e as rotinas de envio pausadas.");
}

const fetchAllowed = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    return Promise.reject(new Error("O ensaio de recuperação só permite serviços locais."));
  }
  return fetchAllowed(input, options);
};
