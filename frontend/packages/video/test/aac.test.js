// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from "vitest";
import { ensureAacEncoder, resetAacEncoder } from "../src/aac.js";

afterEach(() => {
  resetAacEncoder();
  delete globalThis.MediabunnyAacEncoder;
});

function fakeExtension() {
  const ext = { registered: 0 };
  ext.registerAacEncoder = () => ext.registered++;
  return ext;
}

describe("ensureAacEncoder", () => {
  test("leaves a browser that has AAC alone", async () => {
    const loads = [];
    const loaded = await ensureAacEncoder("/aac.js", {
      canEncode: async () => true,
      load: async (url) => loads.push(url),
    });
    expect(loaded).toBe(false);
    expect(loads).toEqual([]);
  });

  test("loads and registers the extension once where AAC is missing", async () => {
    const ext = fakeExtension();
    const loads = [];
    const options = {
      canEncode: async () => false,
      load: async (url) => {
        loads.push(url);
        globalThis.MediabunnyAacEncoder = ext;
      },
    };
    expect(await ensureAacEncoder("/aac.js", options)).toBe(true);
    expect(await ensureAacEncoder("/aac.js", options)).toBe(true);
    expect(loads).toEqual(["/aac.js"]);
    expect(ext.registered).toBe(1);
    // The script build finds the engine's Mediabunny as a global.
    expect(typeof globalThis.Mediabunny.registerEncoder).toBe("function");
  });

  test("tries again after a failed load", async () => {
    const failing = {
      canEncode: async () => false,
      load: async () => {
        throw new Error("offline");
      },
    };
    await expect(ensureAacEncoder("/aac.js", failing)).rejects.toThrow(
      "offline",
    );
    const ext = fakeExtension();
    const loaded = await ensureAacEncoder("/aac.js", {
      canEncode: async () => false,
      load: async () => {
        globalThis.MediabunnyAacEncoder = ext;
      },
    });
    expect(loaded).toBe(true);
    expect(ext.registered).toBe(1);
  });

  test("fails when the script defines no extension", async () => {
    await expect(
      ensureAacEncoder("/aac.js", {
        canEncode: async () => false,
        load: async () => {},
      }),
    ).rejects.toThrow("did not load");
  });
});
