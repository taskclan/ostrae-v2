// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Its own config, so the frontend root's storybook project does not take
// over `vitest run` here.

import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/**/*.test.js"],
          exclude: ["test/**/*.browser.test.js"],
          environment: "node",
        },
      },
      {
        test: {
          name: "browser",
          include: ["test/**/*.browser.test.js"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            // Headless Firefox in the devenv container crashes on most runs
            // once a page uses WebCodecs, even only to ask what it supports,
            // with media sandboxes on or off. It runs no tests here until
            // that is solved; Firefox is checked by hand on the desktop.
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
