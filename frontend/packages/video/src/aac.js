// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// AAC where the browser cannot encode it. Chromium builds without the
// proprietary codecs, like the one the exporter drives, have no AAC
// encoder, and an export would fall back to Opus sound, which some
// players do not take. Mediabunny's AAC extension, a WASM build of
// FFmpeg's encoder, fills the gap. It is about a megabyte, so it is not
// bundled: it is loaded as a script from `url`, only when needed.

import * as mediabunny from "mediabunny";
import { canEncodeAudio } from "mediabunny";

const AAC = { numberOfChannels: 2, sampleRate: 48_000 };

let pending = null;

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`cannot load ${url}`));
    document.head.appendChild(script);
  });
}

// Makes AAC encodable, loading the extension from `url` if the browser
// cannot. Resolves to true when it loaded the extension, false when the
// browser had its own encoder. `load` and `canEncode` are for tests.
export function ensureAacEncoder(
  url,
  { load = loadScript, canEncode = canEncodeAudio } = {},
) {
  if (!pending) {
    pending = (async () => {
      if (await canEncode("aac", AAC)) return false;
      // The extension's script build finds Mediabunny as a global; it
      // must be the engine's own, where the encoder gets registered.
      globalThis.Mediabunny ??= mediabunny;
      await load(url);
      const ext = globalThis.MediabunnyAacEncoder;
      if (!ext) throw new Error("the AAC encoder did not load");
      ext.registerAacEncoder();
      return true;
    })().catch((error) => {
      pending = null;
      throw error;
    });
  }
  return pending;
}

// For tests: forget an earlier call.
export function resetAacEncoder() {
  pending = null;
}
