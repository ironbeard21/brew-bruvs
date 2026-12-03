// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Postgres tests migrate up and roll back through every migration; 5 s is too tight on CI.
    testTimeout: 30_000,
  },
});
