import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  type ApiBlock,
  type ComponentConfig,
  type Config,
  parseConfig,
  resolveConfigPath,
  validateComponents,
} from "../config-parser.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "config-parser-test-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeTmp(relPath: string, content: string): string {
  const abs = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
  return abs;
}

function touchSpec(name: string): void {
  writeTmp(name, "openapi: 3.0.0\n");
}

// ---------------------------------------------------------------------------
// Minimal valid config YAML
// ---------------------------------------------------------------------------

const VALID_YAML = `
components:
  - name: backend-api
    path: backend/api
    api:
      openapi: server.yaml
      prefix: /api

  - name: workers-api
    path: cloudflare/workers/api
    api:
      openapi: edge.yaml
      prefix: /edge
    calls: [backend-api]

  - name: frontend
    path: frontend
    calls: [backend-api, workers-api]
`.trim();

/** Write a valid config.yaml and the referenced spec files. */
function writeValidConfig(): string {
  touchSpec("server.yaml");
  touchSpec("edge.yaml");
  return writeTmp("config.yaml", VALID_YAML);
}

// ---------------------------------------------------------------------------
// resolveConfigPath
// ---------------------------------------------------------------------------

describe("resolveConfigPath", () => {
  test("returns packages/openapi/config.yaml under the given root", () => {
    const result = resolveConfigPath("/some/repo");
    expect(result).toBe(
      path.join("/some/repo", "packages", "openapi", "config.yaml"),
    );
  });
});

// ---------------------------------------------------------------------------
// parseConfig — happy path
// ---------------------------------------------------------------------------

describe("parseConfig — happy path", () => {
  test("parses a valid config and returns typed Config", () => {
    const configPath = writeValidConfig();
    const config: Config = parseConfig(configPath, tmpDir);

    expect(config.components).toHaveLength(3);
  });

  test("backend-api component has expected shape", () => {
    const configPath = writeValidConfig();
    const { components } = parseConfig(configPath, tmpDir);
    const backend = components.find((c) => c.name === "backend-api");

    expect(backend).toBeDefined();
    expect(backend?.path).toBe("backend/api");
    expect(backend?.api?.openapi).toBe("server.yaml");
    expect(backend?.api?.prefix).toBe("/api");
    expect(backend?.calls).toBeUndefined();
  });

  test("workers-api component has expected calls", () => {
    const configPath = writeValidConfig();
    const { components } = parseConfig(configPath, tmpDir);
    const workers = components.find((c) => c.name === "workers-api");

    expect(workers?.calls).toEqual(["backend-api"]);
  });

  test("frontend component has no api block", () => {
    const configPath = writeValidConfig();
    const { components } = parseConfig(configPath, tmpDir);
    const frontend = components.find((c) => c.name === "frontend");

    expect(frontend?.api).toBeUndefined();
    expect(frontend?.calls).toEqual(["backend-api", "workers-api"]);
  });

  test("openapiDir defaults to the directory containing configPath", () => {
    touchSpec("server.yaml");
    touchSpec("edge.yaml");
    const configPath = writeTmp("config.yaml", VALID_YAML);
    // No explicit openapiDir — should default to tmpDir (same dir as config.yaml)
    expect(() => parseConfig(configPath)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// parseConfig — Rule 1: components non-empty
// ---------------------------------------------------------------------------

describe("parseConfig — Rule 1: components is an array", () => {
  test("throws when components key is missing", () => {
    const p = writeTmp("config.yaml", "foo: bar\n");
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /"components" must be an array/,
    );
  });

  test("accepts an empty components array (zero-spec / clean-slate config)", () => {
    const p = writeTmp("config.yaml", "components: []\n");
    const config = parseConfig(p, tmpDir);
    expect(config.components).toEqual([]);
  });

  test("throws when config root is not an object", () => {
    const p = writeTmp("config.yaml", "- just\n- a\n- list\n");
    expect(() => parseConfig(p, tmpDir)).toThrow(/root must be an object/);
  });

  test("throws when file is empty", () => {
    const p = writeTmp("config.yaml", "");
    // js-yaml v5 throws on an empty document (v4 returned undefined), so an
    // empty file now surfaces via parseConfig's parse-failure wrapper.
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /Failed to parse config\.yaml/,
    );
  });
});

// ---------------------------------------------------------------------------
// parseConfig — file-level errors
// ---------------------------------------------------------------------------

describe("parseConfig — file errors", () => {
  test("throws when config file does not exist", () => {
    expect(() => parseConfig("/no/such/config.yaml", tmpDir)).toThrow(
      /not found/,
    );
  });

  test("throws when YAML is invalid", () => {
    const p = writeTmp("config.yaml", "components:\n  - : bad\n    : yaml\n");
    expect(() => parseConfig(p, tmpDir)).toThrow(/Failed to parse/);
  });
});

// ---------------------------------------------------------------------------
// parseConfig — component field validation
// ---------------------------------------------------------------------------

describe("parseConfig — component field validation", () => {
  function singleComponent(yaml: string): string {
    return writeTmp("config.yaml", `components:\n${yaml}`);
  }

  test("throws when component name is missing", () => {
    touchSpec("server.yaml");
    const p = singleComponent("  - path: backend/api\n");
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /name must be a non-empty string/,
    );
  });

  test("throws when component path is missing", () => {
    touchSpec("server.yaml");
    const p = singleComponent("  - name: foo\n");
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /path must be a non-empty string/,
    );
  });

  test("throws when component is not an object", () => {
    const p = singleComponent("  - just-a-string\n");
    expect(() => parseConfig(p, tmpDir)).toThrow(/must be an object/);
  });

  test("throws when api block is not an object", () => {
    const p = singleComponent(
      "  - name: foo\n    path: foo\n    api: not-an-object\n",
    );
    expect(() => parseConfig(p, tmpDir)).toThrow(/api must be an object/);
  });

  test("throws when api.openapi is missing", () => {
    const p = singleComponent(
      "  - name: foo\n    path: foo\n    api:\n      prefix: /api\n",
    );
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /api.openapi must be a non-empty string/,
    );
  });

  test("throws when api.openapi is an empty string", () => {
    const p = singleComponent(
      '  - name: foo\n    path: foo\n    api:\n      openapi: ""\n      prefix: /api\n',
    );
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /api.openapi must be a non-empty string/,
    );
  });

  test("throws when api.prefix does not start with /", () => {
    touchSpec("server.yaml");
    const p = singleComponent(
      "  - name: foo\n    path: foo\n    api:\n      openapi: server.yaml\n      prefix: api\n",
    );
    expect(() => parseConfig(p, tmpDir)).toThrow(/api.prefix must start with/);
  });

  test("throws when calls is not an array", () => {
    touchSpec("server.yaml");
    const p = singleComponent(
      "  - name: foo\n    path: foo\n    api:\n      openapi: server.yaml\n      prefix: /api\n    calls: some-string\n",
    );
    expect(() => parseConfig(p, tmpDir)).toThrow(/calls must be an array/);
  });

  test("throws when calls contains a non-string entry", () => {
    touchSpec("server.yaml");
    const p = singleComponent(
      "  - name: foo\n    path: foo\n    api:\n      openapi: server.yaml\n      prefix: /api\n    calls: [123]\n",
    );
    expect(() => parseConfig(p, tmpDir)).toThrow(
      /calls entries must be strings/,
    );
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 2: unique names
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 2: unique names", () => {
  test("returns error for duplicate component names", () => {
    const comp: ComponentConfig = { name: "foo", path: "a" };
    const dup: ComponentConfig = { name: "foo", path: "b" };
    const errors = validateComponents([comp, dup], tmpDir);
    expect(
      errors.some((e) => e.includes('Duplicate component name: "foo"')),
    ).toBe(true);
  });

  test("no error for unique names", () => {
    const components: ComponentConfig[] = [
      { name: "foo", path: "a" },
      { name: "bar", path: "b" },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(
      errors.filter((e) => e.includes("Duplicate component name")),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 3: unique paths
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 3: unique paths", () => {
  test("returns error for duplicate component paths", () => {
    const comp: ComponentConfig = { name: "foo", path: "same/path" };
    const dup: ComponentConfig = { name: "bar", path: "same/path" };
    const errors = validateComponents([comp, dup], tmpDir);
    expect(
      errors.some((e) => e.includes('Duplicate component path: "same/path"')),
    ).toBe(true);
  });

  test("no error for unique paths", () => {
    const components: ComponentConfig[] = [
      { name: "foo", path: "path/a" },
      { name: "bar", path: "path/b" },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(
      errors.filter((e) => e.includes("Duplicate component path")),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 4: calls references known names
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 4: calls references existing names", () => {
  test("returns error when calls references unknown component", () => {
    const components: ComponentConfig[] = [
      { name: "foo", path: "a", calls: ["nonexistent"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes('"nonexistent"'))).toBe(true);
    expect(errors.some((e) => e.includes('"foo"'))).toBe(true);
  });

  test("no error when calls references a known component with api", () => {
    touchSpec("server.yaml");
    const api: ApiBlock = {
      openapi: "server.yaml",
      prefix: "/api",
    };
    const components: ComponentConfig[] = [
      { name: "backend", path: "backend/api", api },
      { name: "frontend", path: "frontend", calls: ["backend"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.filter((e) => e.includes("calls unknown"))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 5: called components must have api
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 5: called components must have api block", () => {
  test("returns error when called component has no api", () => {
    const components: ComponentConfig[] = [
      { name: "no-api", path: "no-api" },
      { name: "consumer", path: "consumer", calls: ["no-api"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes('"no-api" has no api block'))).toBe(
      true,
    );
  });

  test("no error when called component has an api block", () => {
    touchSpec("server.yaml");
    const api: ApiBlock = {
      openapi: "server.yaml",
      prefix: "/api",
    };
    const components: ComponentConfig[] = [
      { name: "provider", path: "provider", api },
      { name: "consumer", path: "consumer", calls: ["provider"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.filter((e) => e.includes("no api block"))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 6: no cycles
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 6: no cycles in calls graph", () => {
  test("detects a direct self-loop", () => {
    const components: ComponentConfig[] = [
      { name: "foo", path: "a", calls: ["foo"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes("Cycle detected"))).toBe(true);
    expect(errors.some((e) => e.includes("foo"))).toBe(true);
  });

  test("detects a two-node cycle and includes both nodes in the path", () => {
    touchSpec("a.yaml");
    touchSpec("b.yaml");
    const apiA: ApiBlock = { openapi: "a.yaml", prefix: "/a" };
    const apiB: ApiBlock = { openapi: "b.yaml", prefix: "/b" };
    const components: ComponentConfig[] = [
      { name: "a", path: "service-a", api: apiA, calls: ["b"] },
      { name: "b", path: "service-b", api: apiB, calls: ["a"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes("Cycle detected"))).toBe(true);
    const cycleError = errors.find((e) => e.includes("Cycle detected")) ?? "";
    expect(cycleError).toMatch(/a.*→.*b|b.*→.*a/);
  });

  test("detects a transitive cycle a→b→c→a", () => {
    touchSpec("a.yaml");
    touchSpec("b.yaml");
    touchSpec("c.yaml");
    const apiA: ApiBlock = { openapi: "a.yaml", prefix: "/a" };
    const apiB: ApiBlock = { openapi: "b.yaml", prefix: "/b" };
    const apiC: ApiBlock = { openapi: "c.yaml", prefix: "/c" };
    const components: ComponentConfig[] = [
      { name: "a", path: "sa", api: apiA, calls: ["b"] },
      { name: "b", path: "sb", api: apiB, calls: ["c"] },
      { name: "c", path: "sc", api: apiC, calls: ["a"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes("Cycle detected"))).toBe(true);
  });

  test("no error for a valid DAG", () => {
    touchSpec("server.yaml");
    touchSpec("edge.yaml");
    const apiBackend: ApiBlock = {
      openapi: "server.yaml",
      prefix: "/api",
    };
    const apiWorkers: ApiBlock = {
      openapi: "edge.yaml",
      prefix: "/edge",
    };
    const components: ComponentConfig[] = [
      { name: "backend", path: "backend/api", api: apiBackend },
      {
        name: "workers",
        path: "workers/api",
        api: apiWorkers,
        calls: ["backend"],
      },
      { name: "frontend", path: "frontend", calls: ["backend", "workers"] },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.filter((e) => e.includes("Cycle"))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 7: api.openapi file exists
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 7: api.openapi file exists", () => {
  test("returns error when spec file does not exist", () => {
    const api: ApiBlock = {
      openapi: "missing.yaml",
      prefix: "/api",
    };
    const components: ComponentConfig[] = [{ name: "foo", path: "foo", api }];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes("missing.yaml"))).toBe(true);
    expect(errors.some((e) => e.includes("not found"))).toBe(true);
  });

  test("no error when spec file exists", () => {
    touchSpec("server.yaml");
    const api: ApiBlock = {
      openapi: "server.yaml",
      prefix: "/api",
    };
    const components: ComponentConfig[] = [{ name: "foo", path: "foo", api }];
    const errors = validateComponents(components, tmpDir);
    expect(errors.filter((e) => e.includes("not found"))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// validateComponents — Rule 8: no duplicate api.openapi values
// ---------------------------------------------------------------------------

describe("validateComponents — Rule 8: no duplicate api.openapi values", () => {
  test("returns error for duplicate api.openapi filenames", () => {
    touchSpec("server.yaml");
    const api: ApiBlock = {
      openapi: "server.yaml",
      prefix: "/api",
    };
    const components: ComponentConfig[] = [
      { name: "foo", path: "a", api },
      { name: "bar", path: "b", api: { ...api, prefix: "/other" } },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(errors.some((e) => e.includes("Duplicate api.openapi"))).toBe(true);
    expect(errors.some((e) => e.includes('"server.yaml"'))).toBe(true);
  });

  test("no error when api.openapi values are unique", () => {
    touchSpec("a.yaml");
    touchSpec("b.yaml");
    const components: ComponentConfig[] = [
      {
        name: "foo",
        path: "a",
        api: { openapi: "a.yaml", prefix: "/a" },
      },
      {
        name: "bar",
        path: "b",
        api: { openapi: "b.yaml", prefix: "/b" },
      },
    ];
    const errors = validateComponents(components, tmpDir);
    expect(
      errors.filter((e) => e.includes("Duplicate api.openapi")),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// parseConfig — validation error accumulation
// ---------------------------------------------------------------------------

describe("parseConfig — multiple errors reported together", () => {
  test("throws with all validation errors listed", () => {
    // Two components with same name AND duplicate path
    const yaml = `
components:
  - name: dup
    path: same/path
  - name: dup
    path: same/path
`.trim();
    const p = writeTmp("config.yaml", yaml);
    let caught: Error | null = null;
    try {
      parseConfig(p, tmpDir);
    } catch (e) {
      caught = e as Error;
    }
    expect(caught).not.toBeNull();
    expect(caught?.message).toContain("Duplicate component name");
    expect(caught?.message).toContain("Duplicate component path");
  });
});

// ---------------------------------------------------------------------------
// clientMode (per-component orval client flavour, Path B)
// ---------------------------------------------------------------------------

describe("parseConfig — clientMode", () => {
  const CLIENT_MODE_YAML = (mode: string): string =>
    `
components:
  - name: workers-api
    path: cloudflare/workers/api
    api:
      openapi: edge.yaml
      prefix: /edge

  - name: mobile-app
    path: mobile/app
    clientMode: ${mode}
    calls: [workers-api]
`.trim();

  function writeClientModeConfig(mode: string): string {
    touchSpec("edge.yaml");
    return writeTmp("config.yaml", CLIENT_MODE_YAML(mode));
  }

  test("parses clientMode: react-query on a consumer", () => {
    const configPath = writeClientModeConfig("react-query");
    const { components } = parseConfig(configPath, tmpDir);
    const mobile = components.find((c) => c.name === "mobile-app");
    expect(mobile?.clientMode).toBe("react-query");
    expect(mobile?.calls).toEqual(["workers-api"]);
  });

  test("parses clientMode: fetch explicitly", () => {
    const configPath = writeClientModeConfig("fetch");
    const { components } = parseConfig(configPath, tmpDir);
    expect(components.find((c) => c.name === "mobile-app")?.clientMode).toBe(
      "fetch",
    );
  });

  test("clientMode is undefined when omitted (default fetch behaviour)", () => {
    const configPath = writeValidConfig();
    const { components } = parseConfig(configPath, tmpDir);
    for (const c of components) {
      expect(c.clientMode).toBeUndefined();
    }
  });

  test("rejects an unknown clientMode value", () => {
    const configPath = writeClientModeConfig("swr");
    expect(() => parseConfig(configPath, tmpDir)).toThrow(
      /clientMode must be one of/,
    );
  });
});

// ---------------------------------------------------------------------------
// Type re-export sanity check
// ---------------------------------------------------------------------------

describe("type exports", () => {
  test("Config, ComponentConfig, ApiBlock are assignable from parser output", () => {
    const configPath = writeValidConfig();
    const config: Config = parseConfig(configPath, tmpDir);
    const first: ComponentConfig = config.components[0]!;
    const api: ApiBlock | undefined = first.api;
    // If TypeScript compiles this, the types are correct
    expect(api).toBeDefined();
  });
});
