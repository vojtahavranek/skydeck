// The form of the Windows shortcut file (S2 5.6, src/window/shell-link.ts): the writer against a
// file written out here by hand from the specification, never against the reader or the builder's
// own parts; the reader on that file, on what Windows may make of it, and on anything else.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildShellLink, readShellLink } from '../../src/window/shell-link.ts';

/** Bytes from lines of hexadecimal digits; what follows a `#` says what they are. */
const hex = (text: string): Buffer => Buffer.from(text.replace(/#.*|\s+/g, ''), 'hex');

const HEADER = hex(`
  4c000000                            # 2.1 HeaderSize
  01140200 00000000 c0000000 00000046 # 2.1 LinkCLSID 00021401-0000-0000-C000-000000000046
  e4020402                            # 2.1.1 LinkFlags: 0x020402e4, see the second test
  00000000                            # 2.1 FileAttributes
  00000000 00000000                   # 2.1 CreationTime
  00000000 00000000                   # 2.1 AccessTime
  00000000 00000000                   # 2.1 WriteTime
  00000000                            # 2.1 FileSize
  00000000                            # 2.1 IconIndex
  01000000                            # 2.1 ShowCommand: SW_SHOWNORMAL
  0000 0000 00000000 00000000         # 2.1 HotKey, Reserved1, Reserved2, Reserved3
`);
const STRINGS = hex(`
  0200 4e00 6100                      # 2.4 NAME_STRING: 2 characters, Na
  0300 2d00 6400 2000                 # 2.4 COMMAND_LINE_ARGUMENTS: 3, -d and a space
  0400 4300 3a00 5c00 5901            # 2.4 ICON_LOCATION: 4, C:, a backslash and U+0159
`);
/** 2.5.4: BlockSize, BlockSignature, TargetAnsi (260 bytes), TargetUnicode (520 bytes): "%w%\\x". */
const ENVIRONMENT = Buffer.concat([
  hex('14030000 010000a0'),
  hex('25 77 25 5c 78'),
  Buffer.alloc(255),
  hex('2500 7700 2500 5c00 7800'),
  Buffer.alloc(510),
]);
const TERMINAL = hex('00000000'); // 2.5 TerminalBlock
const WHOLE = Buffer.concat([HEADER, STRINGS, ENVIRONMENT, TERMINAL]);
const TEXTS = { name: 'Na', args: '-d ', icon: 'C:\\ř' };

/** The hand-written file with other flags added and `extra` between the header and the texts. */
function withParts(flags: number, extra: Buffer): Buffer {
  const header = Buffer.from(HEADER);
  header.writeUInt32LE(header.readUInt32LE(0x14) | flags, 0x14);
  return Buffer.concat([header, extra, STRINGS, ENVIRONMENT, TERMINAL]);
}

/** 2.2: IDListSize (without itself), one ItemID (its size with itself, its data), TerminalID. */
const ID_LIST = hex('0800 0600 aabbccdd 0000');
/** 2.3: a LinkInfo with LinkInfoSize 0x1c and a header of the same size, and nothing else set. */
const LINK_INFO = hex('1c000000 1c000000 00000000 00000000 00000000 00000000 00000000');

test('the file is byte for byte what the specification says', () => {
  const built = buildShellLink({ target: '%w%\\x', ...TEXTS });
  assert.equal(Buffer.from(built).toString('hex'), WHOLE.toString('hex'));
});

test('its flags are the parts it has, and no more', () => {
  // 2.1.1, by the number of the bit: HasName 2, HasArguments 5, HasIconLocation 6, IsUnicode 7,
  // HasExpString 9, ForceNoLinkTrack 18, PreferEnvironmentPath 25.
  const flags = [2, 5, 6, 7, 9, 18, 25].reduce((sum, bit) => sum + 2 ** bit, 0);
  assert.equal(HEADER.readUInt32LE(0x14), flags);
});

test('the reader gives the three texts', () => {
  assert.deepEqual(readShellLink(WHOLE), TEXTS);
});

test('the reader passes over what Windows may add when it saves the file again', () => {
  assert.deepEqual(readShellLink(withParts(1, ID_LIST)), TEXTS, 'an item id list');
  assert.deepEqual(readShellLink(withParts(2, LINK_INFO)), TEXTS, 'a LinkInfo');
  assert.deepEqual(readShellLink(withParts(3, Buffer.concat([ID_LIST, LINK_INFO]))), TEXTS);
  // A relative path (bit 3) and a working directory (bit 4) stand between name and arguments.
  const header = Buffer.from(HEADER);
  header.writeUInt32LE(header.readUInt32LE(0x14) | 0x18, 0x14);
  const [name, rest] = [STRINGS.subarray(0, 6), STRINGS.subarray(6)];
  const between = hex('0100 7200 0100 7700');
  const tracker = Buffer.concat([hex('60000000 030000a0'), Buffer.alloc(0x58)]); // 2.5.10
  assert.deepEqual(
    readShellLink(Buffer.concat([header, name, between, rest, tracker, ENVIRONMENT, TERMINAL])),
    TEXTS,
  );
});

test('a text the file does not have is empty', () => {
  const header = Buffer.from(HEADER);
  header.writeUInt32LE(0x80, 0x14);
  assert.deepEqual(readShellLink(Buffer.concat([header, TERMINAL])), {
    name: '',
    args: '',
    icon: '',
  });
});

test('a file cut short anywhere, or with bytes after its end, is no shortcut', () => {
  for (const whole of [WHOLE, withParts(3, Buffer.concat([ID_LIST, LINK_INFO]))]) {
    for (let length = 0; length < whole.length; length++) {
      assert.equal(readShellLink(whole.subarray(0, length)), null, `the first ${length} bytes`);
    }
    assert.equal(readShellLink(Buffer.concat([whole, Buffer.alloc(1)])), null);
  }
});

test('another header, class id or text encoding is no shortcut of ours', () => {
  for (const [at, byte] of [
    [0, 0x4d],
    [4, 0x02],
    [19, 0x47],
    [0x14, 0x64], // IsUnicode is not set
  ] as const) {
    const other = Buffer.from(WHOLE);
    other[at] = byte;
    assert.equal(readShellLink(other), null, `byte ${at}`);
  }
});

test('sizes that lie and random bytes give null, never an error', () => {
  // A LinkInfo of size 0, whose bytes would otherwise pass for two empty texts, then a third.
  const noInfo = Buffer.concat([HEADER, hex('00000000 0000 00000000')]);
  noInfo.writeUInt32LE(noInfo.readUInt32LE(0x14) | 2, 0x14);
  assert.equal(readShellLink(noInfo), null, 'a LinkInfo smaller than its size field');
  const farInfo = Buffer.from(LINK_INFO);
  farInfo.writeUInt32LE(0xffffffff, 0);
  assert.equal(readShellLink(withParts(2, farInfo)), null, 'a LinkInfo that leaves the file');
  let seed = 1;
  const random = (): number => (seed = (seed * 48271) % 0x7fffffff);
  for (let i = 0; i < 2000; i++) {
    const noise = Buffer.from(Array.from({ length: random() % 200 }, () => random() & 0xff));
    assert.equal(readShellLink(noise), null);
    readShellLink(Buffer.concat([HEADER, noise])); // whatever it says, it does not throw
    const flipped = Buffer.from(WHOLE);
    flipped[random() % flipped.length] = random() & 0xff;
    readShellLink(flipped);
  }
});

test('names with other letters and spaces come back as they were', () => {
  const texts = {
    name: 'Starts WSL and opens the skydeck window',
    args: '-d Debian-12 -u jiri --exec /bin/sh "/home/jiri/my projects/𝄞/bin/skydeck-shortcut"',
    icon: 'C:\\Users\\Jiří Novák\\AppData\\Local\\skydeck\\skydeck-shortcut.ico',
  };
  assert.deepEqual(readShellLink(buildShellLink({ target: '%w%\\x', ...texts })), texts);
});

test('a text the form has no room for is refused', () => {
  const link = { target: '%w%\\x', ...TEXTS };
  assert.throws(() => buildShellLink({ ...link, name: 'n'.repeat(261) }), RangeError);
  assert.throws(() => buildShellLink({ ...link, icon: 'n'.repeat(261) }), RangeError);
  assert.throws(() => buildShellLink({ ...link, args: 'n'.repeat(0x10000) }), RangeError);
  assert.throws(() => buildShellLink({ ...link, target: 'n'.repeat(260) }), RangeError);
  assert.throws(() => buildShellLink({ ...link, target: 'ř' }), RangeError);
  assert.throws(() => buildShellLink({ ...link, target: '' }), RangeError);
  const long = 'n'.repeat(5000);
  assert.equal(readShellLink(buildShellLink({ ...link, args: long }))?.args, long);
});
