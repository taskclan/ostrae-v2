// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// A packed run of still images, how frame jobs take and give frames:
//
//   "OSTF", u32 count, then per image u32 length and its bytes
//
// all numbers little-endian. The editor packs JPEG files.

const MAGIC = "OSTF";

// The images in a pack, as Buffers. Throws `bad-media` when it is not.
export function unpack(buf) {
  const bad = () => Object.assign(new Error("not a frame pack"), { code: "bad-media" });
  if (buf.length < 8 || buf.toString("ascii", 0, 4) !== MAGIC) throw bad();
  const count = buf.readUInt32LE(4);
  const out = [];
  let at = 8;
  for (let i = 0; i < count; i++) {
    if (at + 4 > buf.length) throw bad();
    const size = buf.readUInt32LE(at);
    if (at + 4 + size > buf.length) throw bad();
    out.push(buf.subarray(at + 4, at + 4 + size));
    at += 4 + size;
  }
  return out;
}

export function pack(images) {
  const head = Buffer.alloc(8);
  head.write(MAGIC, 0, "ascii");
  head.writeUInt32LE(images.length, 4);
  const parts = [head];
  for (const image of images) {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(image.length, 0);
    parts.push(size, image);
  }
  return Buffer.concat(parts);
}
