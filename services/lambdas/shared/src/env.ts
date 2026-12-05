function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function getDbConfig() {
  return {
    connectionString: requireEnv("DATABASE_URL"),
  };
}

export { requireEnv };
