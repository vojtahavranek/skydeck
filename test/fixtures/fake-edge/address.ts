/** An installed app's id on Edge's command line, and the argument that carries the address for it. */
const APP_ID = /^--app-id=[a-p]{32}$/;
const FOR_APP = '--app-launch-url-for-shortcuts-menu-item=';

/**
 * The address the Edge of `argv` opens (S2 5.3): that of `--app`, or, with an installed app's id,
 * that of the argument Edge reads only beside the id. null when it opens none, or both forms are
 * there.
 */
export function launchAddress(argv: readonly string[]): string | null {
  const plain = argv.filter((arg) => arg.startsWith('--app='));
  const ofApp = argv.filter((arg) => arg.startsWith(FOR_APP));
  const ids = argv.filter((arg) => APP_ID.test(arg));
  if (plain.length === 1 && ofApp.length === 0 && ids.length === 0) {
    return plain[0]?.slice('--app='.length) ?? null;
  }
  if (plain.length === 0 && ofApp.length === 1 && ids.length === 1) {
    return ofApp[0]?.slice(FOR_APP.length) ?? null;
  }
  return null;
}
