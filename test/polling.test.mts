import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type Query = { queryKey: unknown[]; queryFn: () => unknown; refetchInterval: number | false; enabled?: boolean };

/** Renders one component with stubbed hooks and returns the queries it starts. */
async function queriesOf(file: string, component: string, props: unknown, data?: unknown) {
  const source = await readFile(new URL(`../client/${file}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const queries: Query[] = [];
  const any: unknown = new Proxy(() => undefined, { get: (_target, key) => key === Symbol.toPrimitive ? () => "" : any });
  const stubs: Record<string, unknown> = {
    "react/jsx-runtime": { jsx: (type: unknown, value: unknown) => ({ type, props: value }), jsxs: (type: unknown, value: unknown) => ({ type, props: value }) },
    "react": { useState: (value: unknown) => [value, () => {}], useEffect: () => {}, useRef: (current: unknown) => ({ current }), useMemo: (make: () => unknown) => make() },
    "@tanstack/react-query": {
      useQuery: (query: Query) => { queries.push(query); return { data: query.queryKey[1] === "snapshot" ? data : undefined }; },
      useMutation: () => ({}), useQueryClient: () => ({}),
    },
    "@getpaseo/plugin/client": { useRpc: () => (input: unknown) => input, useWorkspace: () => "/project", useAgent: () => "claude" },
    "../shared/projects": await import("../shared/projects.ts"),
    "./configuration": { hasUnsaved: () => false },
  };
  const exports = {} as Record<string, (value: unknown) => unknown>;
  runInNewContext(`${compiled}\nexports.target = ${component};`, { exports, console, require: (name: string) => stubs[name] ?? any });
  exports.target(props);
  return queries;
}

const theme = { colors: {} };
// The compiled component builds its input in another realm, so compare plain copies.
const input = (query: Query) => ({ ...(query.queryFn() as object) });
const panel = (cwd: string | undefined, connected: boolean) => queriesOf("main.tsx", "Dashboard", { theme, layout: { compact: false }, cwd },
  { connected, events: [], stats: {}, updatedAt: "2026-01-01T00:00:00Z" });

test("the activity panel polls without the project list and loads the list once a minute", async () => {
  const [activity, list] = await panel(undefined, true);
  assert.equal(activity.refetchInterval, 2000);
  assert.deepEqual(input(activity), { projects: false });
  assert.deepEqual([...list.queryKey], ["concise", "projects"]);
  assert.equal(list.refetchInterval, 60_000);
  assert.deepEqual(input(list), { summary: true, projects: true });
  assert.equal(list.enabled, true);
  assert.equal((await panel(undefined, false))[1].enabled, false);
});

test("a workspace panel never asks for the project list", async () => {
  const [activity, list] = await panel("/project", true);
  assert.deepEqual(input(activity), { cwd: "/project", projects: false });
  assert.equal(list.enabled, false);
});

test("the composer popover polls without the project list", async () => {
  const [activity] = await queriesOf("composer.tsx", "ConciseAgentContent", { theme, workspaceId: "w", agentId: "a", onOpenDetails() {} });
  assert.equal(activity.refetchInterval, 3000);
  assert.deepEqual(input(activity), { cwd: "/project", projects: false });
});
