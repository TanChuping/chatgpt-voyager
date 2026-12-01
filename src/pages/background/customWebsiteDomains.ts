const RESERVED_API_DOMAIN_SUFFIXES = [
  'googleapis.com',
  'accounts.google.com',
  'googleusercontent.com',
  'chromiumapp.org',
] as const;

export function normalizeCustomWebsiteDomain(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/^[^:]+:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/^www\./, '');
  if (!normalized || normalized === '*') return null;
  return normalized;
}

export function isReservedExtensionApiDomain(domainOrPattern: unknown): boolean {
  const normalized = normalizeCustomWebsiteDomain(domainOrPattern);
  if (!normalized) return false;
  return RESERVED_API_DOMAIN_SUFFIXES.some(
    (reserved) => normalized === reserved || normalized.endsWith(`.${reserved}`),
  );
}

export function normalizeCustomWebsiteRegistrationDomains(
  domainList: unknown,
  manifestDefaultDomains: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(domainList)) return [];
  const allowed: string[] = [];
  for (const item of domainList) {
    const normalized = normalizeCustomWebsiteDomain(item);
    if (!normalized) continue;
    if (manifestDefaultDomains.has(normalized)) continue;
    if (isReservedExtensionApiDomain(normalized)) continue;
    allowed.push(normalized);
  }
  return Array.from(new Set(allowed));
}
