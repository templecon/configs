declare const unusedDeclaration: string;

interface GeneratedEnv {
    KV: string;
}

// Merges into a generated base, as Wrangler's `Env` does.
export interface Env extends GeneratedEnv {}

// Describes an untyped external API.
export declare function legacy(input: any): any;
