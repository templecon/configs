// Watches undocumented Oxlint behavior that the README promises and the
// templates rely on: presets composed through `extends` keep their plugins,
// rules, overrides, and options. A failure after an Oxlint upgrade means
// Oxlint changed that behavior, not that this package broke.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

import createOxlintConfig from "@concertypin/config/oxlint";

/** Consumer config that composes base and frontend only through `extends`. */
const extendsConfig = "tests/oxlint-frontend.config.ts";

/**
 * Runs the repository's Oxlint.
 * @param {string} args Arguments after `oxlint`.
 */
function runOxlint(args) {
    const result = spawnSync(`pnpm exec oxlint ${args}`, {
        // Config and fixture paths are relative to the repository root.
        cwd: new URL("..", import.meta.url),
        shell: true,
        encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.ok(result.stdout, `Oxlint printed nothing: ${result.stderr}`);
    return result;
}

/**
 * Lints files with the `extends` config and returns its JSON diagnostics.
 * @param {string[]} files Files to lint.
 */
function lintWithExtends(files) {
    const result = runOxlint(
        `--config ${extendsConfig} --format json ${files.join(" ")}`
    );
    const report = JSON.parse(result.stdout);
    return { status: result.status, diagnostics: report.diagnostics };
}

const base = createOxlintConfig();

describe("Oxlint behavior this package relies on", () => {
    it("carries the base preset's plugins, rules, overrides, and options through extends", () => {
        const result = runOxlint(
            `--config ${extendsConfig} --print-config tests/valid.ts`
        );
        assert.equal(result.status, 0, result.stderr);
        const resolved = JSON.parse(result.stdout);

        assert.deepEqual(resolved.plugins, base.plugins);
        // Oxlint prints `@typescript-eslint/x` as `typescript/x`.
        const missingRules = Object.keys(base.rules ?? {})
            .map((rule) =>
                rule.replace(/^@typescript-eslint\//u, "typescript/")
            )
            .filter((rule) => !(rule in resolved.rules));
        assert.deepEqual(missingRules, []);
        assert.equal(resolved.overrides.length, base.overrides?.length);
        assert.equal(resolved.options.typeAware, true);
        assert.equal(resolved.options.typeCheck, true);
        assert.equal(resolved.options.denyWarnings, true);
    });

    it("applies the inherited type-aware and type-check options", () => {
        const { diagnostics } = lintWithExtends([
            "tests/invalid.deprecated.ts",
            "tests/invalid.typecheck.ts",
        ]);
        const codes = diagnostics.map((diagnostic) => diagnostic.code);

        assert.ok(
            codes.includes("typescript(no-deprecated)"),
            codes.join("\n")
        );
        assert.ok(codes.includes("typescript(TS2322)"), codes.join("\n"));
    });

    it("fails on the inherited eqeqeq warning but ignores nullish comparisons", () => {
        const { status, diagnostics } = lintWithExtends([
            "tests/invalid.eqeqeq.ts",
        ]);

        // The fixture's only finding is a warning, so failing proves denyWarnings.
        assert.notEqual(status, 0);
        assert.deepEqual(
            diagnostics.map((diagnostic) => [
                diagnostic.code,
                diagnostic.labels[0].span.line,
            ]),
            [["eslint(eqeqeq)", 4]]
        );
    });
});
