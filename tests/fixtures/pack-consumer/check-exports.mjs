// Imports every published entry point by package name. What the presets
// contain is tested in the repository; this only proves the packed exports
// resolve and return configs.
import assert from "node:assert/strict";

import createBase from "@concertypin/config/oxlint";
import createFrontend from "@concertypin/config/oxlint/frontend";
import createFormat from "@concertypin/config/oxfmt";
import createFrontendFormat from "@concertypin/config/oxfmt/frontend";

for (const config of [
    createBase(),
    createFrontend({ tailwind: { entryPoint: "src/index.css" } }),
    createFormat(),
    createFrontendFormat(),
]) {
    assert.equal(typeof config, "object");
    assert.notEqual(config, null);
}
