// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Records draw calls on a 2D context.
export function fakeContext2d() {
  const calls = [];
  const ctx = { calls, globalAlpha: 1, save() {}, restore() {} };
  ctx.fillRect = (x, y, w, h) =>
    calls.push(
      x === 0 && y === 0
        ? ["fillRect", ctx.fillStyle]
        : ["fillRect", ctx.fillStyle, Math.round(w), Math.round(h)],
    );
  ctx.translate = (x, y) => calls.push(["translate", x, y]);
  ctx.scale = (x, y) => calls.push(["scale", x, y]);
  ctx.beginPath = () => {};
  ctx.rect = (x, y, w, h) =>
    calls.push(["clipRect", Math.round(x), Math.round(w)]);
  ctx.clip = () => {};
  ctx.rotate = (r) => calls.push(["rotate", Math.round((r * 180) / Math.PI)]);
  // Every glyph half an em wide.
  ctx.measureText = (text) => ({
    width: text.length * parseFloat(/(\d+(\.\d+)?)px/.exec(ctx.font)[1]) * 0.5,
  });
  ctx.drawImage = (img, x, y, w, h) =>
    calls.push([
      "drawImage",
      img.name,
      ctx.globalAlpha,
      Math.round(x),
      Math.round(y),
      Math.round(w),
      Math.round(h),
    ]);
  ctx.fillText = (text, x) =>
    calls.push(
      ctx.textAlign === "center"
        ? ["fillText", text, ctx.globalAlpha]
        : ["fillText", text, ctx.textAlign, Math.round(x)],
    );
  return ctx;
}
