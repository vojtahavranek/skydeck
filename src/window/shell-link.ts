/**
 * The form of a Windows shortcut file, `.lnk` ([MS-SHLLINK], S2 5.6), as bytes: the one place that
 * knows it. Pure: nothing here touches a file or starts a program. skydeck writes the file itself
 * instead of asking a script host of Windows to: nothing is started, no path is quoted into a
 * script, and it works where Windows programs cannot be started from WSL.
 */

/** LinkFlags (2.1.1): which parts the file has. */
const HAS_ID_LIST = 0x1;
const HAS_LINK_INFO = 0x2;
const HAS_NAME = 0x4;
const HAS_RELATIVE_PATH = 0x8;
const HAS_WORKING_DIR = 0x10;
const HAS_ARGUMENTS = 0x20;
const HAS_ICON_LOCATION = 0x40;
const IS_UNICODE = 0x80;
const HAS_EXP_STRING = 0x200;
const FORCE_NO_LINK_TRACK = 0x40000;
/** The target is the path of the EnvironmentVariableDataBlock, so that no item id list is needed. */
const PREFER_ENVIRONMENT_PATH = 0x2000000;

/** ShellLinkHeader (2.1): its size, which is also its first field, and the class id after it. */
const HEADER_SIZE = 0x4c;
const LINK_CLSID = Buffer.from('0114020000000000c000000000000046', 'hex');
const FLAGS_AT = 0x14;
const SHOW_COMMAND_AT = 0x3c;
const SHOW_NORMAL = 1;

/** EnvironmentVariableDataBlock (2.5.4): the target twice, in fixed fields that end in a NUL. */
const ENVIRONMENT_SIZE = 0x314;
const ENVIRONMENT_SIGNATURE = 0xa0000001;
const TARGET_CHARACTERS = 260;

/** StringData (2.4): the longest string but the arguments, which have no limit but their count. */
const MAX_STRING = 260;
const MAX_ARGUMENTS = 0xffff;

/** What a shortcut skydeck writes holds. */
export interface ShellLink {
  /** What it starts: a Windows path in ASCII, `%windir%` and the like allowed. */
  target: string;
  /** The rest of the command line, as the program gets it. */
  args: string;
  /** Its description, which Windows shows over it. */
  name: string;
  /** The Windows path of the icon file; its first icon is taken. */
  icon: string;
}

/** The file. A RangeError for a text the form has no room for. */
export function buildShellLink({ target, args, name, icon }: ShellLink): Uint8Array {
  if (!/^[\x20-\x7e]+$/.test(target) || target.length >= TARGET_CHARACTERS) {
    throw new RangeError("a shortcut's target is 1 to 259 characters of ASCII");
  }
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt32LE(HEADER_SIZE, 0);
  LINK_CLSID.copy(header, 4);
  header.writeUInt32LE(
    HAS_NAME |
      HAS_ARGUMENTS |
      HAS_ICON_LOCATION |
      IS_UNICODE |
      HAS_EXP_STRING |
      FORCE_NO_LINK_TRACK |
      PREFER_ENVIRONMENT_PATH,
    FLAGS_AT,
  );
  header.writeUInt32LE(SHOW_NORMAL, SHOW_COMMAND_AT);
  const environment = Buffer.alloc(ENVIRONMENT_SIZE);
  environment.writeUInt32LE(ENVIRONMENT_SIZE, 0);
  environment.writeUInt32LE(ENVIRONMENT_SIGNATURE, 4);
  environment.write(target, 8, 'latin1');
  environment.write(target, 8 + TARGET_CHARACTERS, 'utf16le');
  return new Uint8Array(
    Buffer.concat([
      header,
      stringData(name, MAX_STRING),
      stringData(args, MAX_ARGUMENTS),
      stringData(icon, MAX_STRING),
      environment,
      Buffer.alloc(4), // the TerminalBlock (2.5)
    ]),
  );
}

/** One StringData (2.4): the count of UTF-16 units, then the text, with no NUL. */
function stringData(text: string, max: number): Buffer {
  if (text.length > max) {
    throw new RangeError(`a text of a shortcut is longer than ${max} characters`);
  }
  const count = Buffer.alloc(2);
  count.writeUInt16LE(text.length);
  return Buffer.concat([count, Buffer.from(text, 'utf16le')]);
}

/**
 * The texts of a shortcut file ('' for one it does not have), or null for anything that is not a
 * whole one with Unicode texts. An item id list and a LinkInfo, which Windows may add when it saves
 * the file again, are passed over by their sizes, and so is every block after the texts.
 */
export function readShellLink(
  bytes: Uint8Array,
): { name: string; args: string; icon: string } | null {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    file.length < HEADER_SIZE ||
    file.readUInt32LE(0) !== HEADER_SIZE ||
    !file.subarray(4, 4 + LINK_CLSID.length).equals(LINK_CLSID)
  ) {
    return null;
  }
  const flags = file.readUInt32LE(FLAGS_AT);
  if ((flags & IS_UNICODE) === 0) return null;
  let at = HEADER_SIZE;
  /** Passes over the next `length` bytes; false when the file does not have them. */
  const skip = (length: number): boolean => {
    at += length;
    return at <= file.length;
  };
  if ((flags & HAS_ID_LIST) !== 0) {
    // 2.2: the size of the list, without the two bytes of the size itself.
    if (at + 2 > file.length || !skip(2 + file.readUInt16LE(at))) return null;
  }
  if ((flags & HAS_LINK_INFO) !== 0) {
    // 2.3: the size of the whole structure, its own four bytes among them.
    if (at + 4 > file.length) return null;
    const size = file.readUInt32LE(at);
    if (size < 4 || !skip(size)) return null;
  }
  const texts = new Map<number, string>();
  for (const flag of [
    HAS_NAME,
    HAS_RELATIVE_PATH,
    HAS_WORKING_DIR,
    HAS_ARGUMENTS,
    HAS_ICON_LOCATION,
  ]) {
    if ((flags & flag) === 0) continue;
    if (at + 2 > file.length) return null;
    const start = at + 2;
    if (!skip(2 + 2 * file.readUInt16LE(at))) return null;
    texts.set(flag, file.toString('utf16le', start, at));
  }
  // 2.5: blocks that begin with their size, up to one smaller than a size, which ends the file.
  for (;;) {
    if (at + 4 > file.length) return null;
    const size = file.readUInt32LE(at);
    if (size < 4) break;
    at += size;
  }
  if (at + 4 !== file.length) return null;
  return {
    name: texts.get(HAS_NAME) ?? '',
    args: texts.get(HAS_ARGUMENTS) ?? '',
    icon: texts.get(HAS_ICON_LOCATION) ?? '',
  };
}
