/**
 * Standard SemVer 2.0.0 implementation for the release planner.
 * Supports 0.x versions, caret ranges, prereleases, and build metadata.
 */

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

/** Parses a version string. Throws on invalid input. */
export function parse(version) {
  const match = SEMVER_PATTERN.exec(version);
  if (!match) throw new Error(`Invalid semver: ${version}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    build: match[5] ? match[5].split('.') : [],
  };
}

export function format(v) {
  let out = `${v.major}.${v.minor}.${v.patch}`;
  if (v.prerelease.length) out += `-${v.prerelease.join('.')}`;
  if (v.build.length) out += `+${v.build.join('.')}`;
  return out;
}

function comparePrerelease(a, b) {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1; // a release is above any prerelease
  if (!b.length) return -1;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const aNum = /^\d+$/.test(a[i]);
    const bNum = /^\d+$/.test(b[i]);
    if (aNum && bNum) return Math.sign(Number(a[i]) - Number(b[i]));
    if (aNum !== bNum) return aNum ? -1 : 1; // numeric identifiers rank below alphanumeric
    return a[i] < b[i] ? -1 : 1;
  }
  return Math.sign(a.length - b.length);
}

/** -1, 0 or 1 as `a` is below, equal to, or above `b` (build metadata ignored, per SemVer). */
export function compare(a, b) {
  const [left, right] = [
    typeof a === 'string' ? parse(a) : a,
    typeof b === 'string' ? parse(b) : b,
  ];
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return Math.sign(left[key] - right[key]);
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

/** Bumps a version by `patch`, `minor`, or `major`. Prerelease and build metadata are dropped. */
export function bump(version, level) {
  const v = parse(version);
  switch (level) {
    case 'major':
      return format({ major: v.major + 1, minor: 0, patch: 0, prerelease: [], build: [] });
    case 'minor':
      return format({ major: v.major, minor: v.minor + 1, patch: 0, prerelease: [], build: [] });
    case 'patch':
      return format({
        major: v.major,
        minor: v.minor,
        patch: v.patch + 1,
        prerelease: [],
        build: [],
      });
    default:
      throw new Error(`Invalid bump level: ${level} (expected patch, minor, or major)`);
  }
}

/**
 * Whether `version` satisfies a caret range (`^1.2.3`), the range the workspace:^ protocol
 * packs to. Cargo semantics: `^1.2.3` accepts `>=1.2.3 <2.0.0`, `^0.2.3` accepts
 * `>=0.2.3 <0.3.0`, `^0.0.3` accepts only `0.0.3`. Prereleases are accepted only when the
 * range names a prerelease of the same numbers.
 */
export function satisfiesCaret(version, base) {
  const v = typeof version === 'string' ? parse(version) : version;
  const b = typeof base === 'string' ? parse(base) : base;
  if (compare(v, b) < 0) return false;
  if (v.major !== b.major) return false;
  if (b.major > 0) return true;
  if (v.minor !== b.minor) return false;
  if (b.minor > 0) return true;
  return v.patch === b.patch;
}

/**
 * The caret range a `workspace:^` dependency on `version` packs to, as a human-readable
 * string (`^1.2.3`). Used to decide whether a dependency bump breaks a dependent's range.
 */
export function caretRange(version) {
  return `^${version}`;
}
