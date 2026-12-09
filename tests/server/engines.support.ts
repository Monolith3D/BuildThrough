// The skip a test takes when it needs a local geometry engine, or a local input such as the CAD
// sources, that this machine does not configure.
//
// The engines (the OpenCascade Python environment, SolidCraft) are installed on the machine and named
// by environment variables, never vendored. Without them such a test is skipped with a reason that
// names what is missing, so a run on a machine without them stays green and says what it did not run.
// With them configured the test runs exactly as before: these helpers only read the configuration.

const configured = (name: string): boolean => Boolean(process.env[name]);

/** False when every variable is set, else the reason naming the first one missing. */
export function unlessConfigured(what: string, ...names: string[]): string | false {
  const missing = names.find(name => !configured(name));
  return missing === undefined ? false : `needs ${what} (${missing}), not configured here`;
}

/** False when any one of the variables is set, else the reason naming them all. */
export function unlessAnyConfigured(what: string, ...names: string[]): string | false {
  return names.some(configured) ? false : `needs ${what} (${names.join(' or ')}), not configured here`;
}
