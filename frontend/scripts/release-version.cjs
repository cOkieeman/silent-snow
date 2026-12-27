/**
 * Shared release version parser for Android, iOS, and macOS build scripts.
 *
 * Supported formats:
 * - 3-part SemVer: `major.minor.patch` (e.g. `0.9.9`, `0.9.10`)
 * - 4-part with `+` (npm build metadata) or `.` (Android compat):
 *   `major.minor.patch+hotfix` or `major.minor.patch.hotfix`, where hotfix is 1-99.
 *
 * Numeric versionCode / CURRENT_PROJECT_VERSION encoding:
 * - Through 0.9.9 (no hotfix): `major * 10000 + minor * 100 + patch` (e.g. 0.9.8 -> 908, 0.9.9 -> 909)
 * - From 0.9.9+1 / 0.9.10 onward: `baseCode * 100 + hotfix` (e.g. 0.9.9+3 -> 90903, 0.9.10 -> 91000)
 */
function parseReleaseVersion(rawVersion) {
  if (typeof rawVersion !== 'string') {
    throw new Error(`Invalid release version: ${String(rawVersion)}`);
  }

  const trimmed = rawVersion.trim();
  const match = trimmed.match(/^(\d+)\.(\d{1,2})\.(\d{1,2})(?:([+.])(\d+))?$/);
  if (!match) {
    throw new Error(`Invalid release version: "${rawVersion}"`);
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const hasHotfix = match[4] !== undefined;
  let hotfix = 0;

  if (hasHotfix) {
    hotfix = Number(match[5]);
    if (!Number.isInteger(hotfix) || hotfix < 1 || hotfix > 99) {
      throw new Error(`Invalid hotfix number in release version "${rawVersion}": expected 1-99`);
    }
  }

  const baseCode = major * 10000 + minor * 100 + patch;
  const versionCode =
    baseCode < 909 || (baseCode === 909 && hotfix === 0)
      ? baseCode
      : baseCode * 100 + hotfix;

  const marketingVersion = `${major}.${minor}.${patch}`;
  const displayVersion = hasHotfix ? `${marketingVersion}.${hotfix}` : marketingVersion;

  return {
    raw: trimmed,
    major,
    minor,
    patch,
    hotfix,
    marketingVersion,
    displayVersion,
    versionCode,
  };
}

module.exports = {
  parseReleaseVersion,
};
