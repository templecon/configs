// Tests of this package's own logic: how the presets are assembled, which
// plugins their rules need, and how the factories validate and copy. What
// Oxlint does with the result is covered by oxlint-canary.test.js and
// pack-check.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import createOxfmtConfig from "@concertypin/config/oxfmt";
import createFrontendOxfmtConfig from "@concertypin/config/oxfmt/frontend";
import createOxlintConfig from "@concertypin/config/oxlint";
import createFrontendOxlintConfig from "@concertypin/config/oxlint/frontend";

/** Rule groups are not a published entry point, so load them from source. */
const ruleGroups = await import(
    new URL("../src/oxlint/rules.ts", import.meta.url).href
);

/** Plugin that provides each rule namespace; unknown namespaces fail closed. */
const pluginByNamespace = new Map([
    ["typescript", "typescript"],
    ["@typescript-eslint", "typescript"],
    ["unicorn", "unicorn"],
    ["import", "import"],
    ["oxc", "oxc"],
    ["vitest", "vitest"],
    ["promise", "promise"],
    ["tailwindcss", "oxlint-tailwindcss"],
]);

/**
 * Names the plugin a rule needs.
 * @param {string} rule Rule name as written in a config.
 * @returns {string | undefined} Plugin name, or undefined for core ESLint rules.
 */
function requiredPlugin(rule) {
    const slash = rule.lastIndexOf("/");
    if (slash === -1) {
        return undefined;
    }
    const plugin = pluginByNamespace.get(rule.slice(0, slash));
    if (plugin === undefined) {
        throw new Error(`No plugin is known for rule ${rule}`);
    }
    return plugin;
}

/**
 * Lists rules whose plugin is not enabled where the rule is configured.
 * Oxlint ignores such rules without any message.
 * @param {import("oxlint").OxlintConfig} config Preset to inspect.
 * @returns {string[]} Rules that would never run.
 */
function rulesWithoutPlugin(config) {
    const enabled = [...(config.plugins ?? []), ...(config.jsPlugins ?? [])];
    const scopes = [
        { rules: config.rules, plugins: enabled },
        ...(config.overrides ?? []).map((override) => ({
            rules: override.rules,
            plugins: [
                ...enabled,
                ...(override.plugins ?? []),
                ...(override.jsPlugins ?? []),
            ],
        })),
    ];
    return scopes.flatMap(({ rules, plugins }) =>
        Object.keys(rules ?? {}).filter((rule) => {
            const plugin = requiredPlugin(rule);
            return plugin !== undefined && !plugins.includes(plugin);
        })
    );
}

/**
 * Oxlint treats `@typescript-eslint/x` and `typescript/x` as one rule.
 * @param {string} rule Rule name as written in a config.
 */
function canonicalRule(rule) {
    return rule.replace(/^@typescript-eslint\//u, "typescript/");
}

/** @param {unknown} value Rule setting, with or without options. */
function isOff(value) {
    const level = Array.isArray(value) ? value[0] : value;
    return level === "off" || level === "allow" || level === 0;
}

/**
 * Lists override entries that change nothing: they turn off a rule that is
 * not on, or set a rule to the value it already has.
 * @param {import("oxlint").OxlintConfig} config Preset whose overrides are checked.
 * @param {Record<string, unknown>} activeRules Rules in effect without overrides.
 * @returns {string[]} The no-op entries as `files: rule`.
 */
function noOpOverrides(config, activeRules) {
    const active = new Map(
        Object.entries(activeRules).map(([rule, value]) => [
            canonicalRule(rule),
            value,
        ])
    );
    return (config.overrides ?? []).flatMap((override) =>
        Object.entries(override.rules ?? {})
            .filter(([rule, value]) => {
                const current = active.get(canonicalRule(rule));
                return isOff(value)
                    ? current === undefined || isOff(current)
                    : JSON.stringify(current) === JSON.stringify(value);
            })
            .map(([rule]) => `${override.files.join(", ")}: ${rule}`)
    );
}

/**
 * Mutates every object and array reachable from a value.
 * @param {unknown} value Value to mutate in place.
 */
function mutateDeep(value) {
    if (Array.isArray(value)) {
        value.forEach(mutateDeep);
        value.push("mutated");
    } else if (typeof value === "object" && value !== null) {
        Object.values(value).forEach(mutateDeep);
        Object.assign(value, { mutated: true });
    }
}

const base = createOxlintConfig();
const frontend = createFrontendOxlintConfig({
    tailwind: { entryPoint: "src/index.css" },
});
const frontendWithoutTailwind = createFrontendOxlintConfig({});

describe("rule plugins", () => {
    it("enables the plugin of every rule each preset configures", () => {
        for (const [name, preset] of Object.entries({
            base,
            frontend,
            frontendWithoutTailwind,
        })) {
            assert.deepEqual(rulesWithoutPlugin(preset), [], name);
        }
    });

    it("reports a rule whose plugin is off and an unknown namespace", () => {
        assert.deepEqual(
            rulesWithoutPlugin({
                plugins: ["typescript"],
                rules: { "@typescript-eslint/no-explicit-any": "error" },
                overrides: [
                    {
                        files: ["tests/**"],
                        rules: { "import/no-cycle": "error" },
                    },
                ],
            }),
            ["import/no-cycle"]
        );
        assert.throws(() => requiredPlugin("react/jsx-key"), /react\/jsx-key/u);
    });

    it("lists the default plugins whose rules come only from Oxlint's defaults", () => {
        // Listing `plugins` replaces Oxlint's defaults. unicorn, oxc, vitest,
        // and promise contribute only default-category rules here, so the
        // namespace check above cannot notice them going missing.
        for (const plugin of [
            "unicorn",
            "typescript",
            "oxc",
            "import",
            "vitest",
            "promise",
        ]) {
            assert.ok(base.plugins?.includes(plugin), plugin);
        }
    });
});

describe("base preset", () => {
    it("contains every rule group exactly once", () => {
        const groups = [
            ruleGroups.typescriptRules,
            ruleGroups.javascriptRules,
            ruleGroups.styleRules,
        ];
        const names = groups.flatMap((group) =>
            Object.keys(group).map(canonicalRule)
        );

        assert.ok(names.length > 0);
        assert.equal(new Set(names).size, names.length, "rule groups overlap");
        assert.deepEqual(base.rules, Object.assign({}, ...groups));
    });

    it("has no override that changes nothing", () => {
        assert.ok((base.overrides ?? []).length > 0);
        // The `scripts/**` no-console override matters only with the frontend
        // preset, which turns no-console on; base alone does not set it.
        assert.deepEqual(
            noOpOverrides(base, { ...base.rules, ...frontend.rules }),
            []
        );
    });

    it("reports no-op overrides across rule name aliases", () => {
        assert.deepEqual(
            noOpOverrides(
                {
                    overrides: [
                        {
                            files: ["tests/**"],
                            rules: {
                                "typescript/no-explicit-any": "off",
                                "no-var": "off",
                                "no-console": "warn",
                            },
                        },
                    ],
                },
                {
                    "@typescript-eslint/no-explicit-any": "warn",
                    "no-console": "warn",
                }
            ),
            ["tests/**: no-var", "tests/**: no-console"]
        );
    });
});

describe("frontend preset", () => {
    it("adds rules without repeating base rules", () => {
        const baseRules = new Set(
            Object.keys(base.rules ?? {}).map(canonicalRule)
        );

        assert.deepEqual(
            Object.keys(frontend.rules ?? {}).filter((rule) =>
                baseRules.has(canonicalRule(rule))
            ),
            []
        );
    });

    it("adds the Tailwind plugin, rules, and entry point only when configured", () => {
        const isTailwindRule = (rule) => rule.startsWith("tailwindcss/");
        const withoutTailwindRules = Object.fromEntries(
            Object.entries(frontend.rules ?? {}).filter(
                ([rule]) => !isTailwindRule(rule)
            )
        );

        assert.ok(Object.keys(frontend.rules ?? {}).some(isTailwindRule));
        assert.deepEqual(frontend.settings, {
            tailwindcss: { entryPoint: "src/index.css" },
        });
        assert.deepEqual(frontendWithoutTailwind.rules, withoutTailwindRules);
        assert.equal(frontendWithoutTailwind.jsPlugins, undefined);
        // Always an object so `settings: frontend.settings` type-checks at the root.
        assert.deepEqual(frontendWithoutTailwind.settings, {});
    });

    it("builds the same preset from the deprecated positional form", () => {
        // oxlint-disable-next-line typescript/no-deprecated
        assert.deepEqual(createFrontendOxlintConfig("src/index.css"), frontend);
    });

    it("rejects options that are not an object", () => {
        // Simulate an untyped JavaScript caller. Referencing a function with a
        // deprecated overload is reported even when no deprecated call is made.
        const untypedCreate = /** @type {(...args: unknown[]) => unknown} */ (
            // oxlint-disable-next-line typescript/no-deprecated
            createFrontendOxlintConfig
        );

        for (const args of [[], [undefined], [null], [5], [true], [[]]]) {
            assert.throws(
                () => untypedCreate(...args),
                { name: "TypeError", message: /expects an options object/u },
                JSON.stringify(args)
            );
        }
    });

    it("rejects a malformed Tailwind option instead of disabling Tailwind", () => {
        const untypedCreate = /** @type {(...args: unknown[]) => unknown} */ (
            // oxlint-disable-next-line typescript/no-deprecated
            createFrontendOxlintConfig
        );
        const invalidArguments = [
            [""],
            [" \t\n"],
            ...[
                null,
                false,
                "",
                0,
                {},
                { entryPoint: 5 },
                { entryPoint: "" },
                { entryPoint: " " },
            ].map((tailwind) => [{ tailwind }]),
        ];

        for (const args of invalidArguments) {
            assert.throws(
                () => untypedCreate(...args),
                { name: "TypeError", message: /nonempty CSS file path/u },
                JSON.stringify(args)
            );
        }
    });

    it("marks only the positional overload deprecated in the published types", () => {
        const declaration = readFileSync(
            new URL("../dist/oxlint/frontend.d.ts", import.meta.url),
            "utf8"
        );
        /** JSDoc block that directly precedes an overload. */
        const docFor = (parameter) =>
            new RegExp(
                String.raw`/\*\*((?:(?!\*/)[\s\S])*)\*/\s*export declare function createFrontendOxlintConfig\(${parameter}\)`,
                "u"
            ).exec(declaration)?.[1];

        assert.match(docFor("entryPoint: string") ?? "", /@deprecated/u);
        assert.doesNotMatch(
            docFor("options: OxlintFrontendConfig") ?? "@deprecated",
            /@deprecated/u
        );
    });
});

describe("factories", () => {
    it("return a fresh deep copy on every call", () => {
        for (const [name, create] of Object.entries({
            createOxlintConfig,
            createFrontendOxlintConfig: () =>
                createFrontendOxlintConfig({
                    tailwind: { entryPoint: "src/index.css" },
                }),
            createOxfmtConfig,
            createFrontendOxfmtConfig,
        })) {
            // An independent baseline, so state shared between calls cannot
            // change it along with the mutated result.
            const baseline = structuredClone(create());
            const first = create();
            mutateDeep(first);

            assert.notDeepEqual(first, baseline, name);
            assert.deepEqual(create(), baseline, name);
        }
    });
});
