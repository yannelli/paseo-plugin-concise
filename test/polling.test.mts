import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type Query = { queryKey: unknown[]; queryFn: () => unknown; refetchInterval: number | false; enabled?: boolean };

/** Renders one component with stubbed hooks and records requests and visible text. */
async function queriesOf(file: string, component: string, props: unknown, data?: unknown, openPicker = false) {
  const source = await readFile(new URL(`../client/${file}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const queries: Query[] = [];
  const labels: string[] = [];
  const state = new Map<number, unknown>();
  let index = 0;
  let open: (() => void) | undefined;
  function useState(initial: unknown) {
    const key = index++;
    return [state.get(key) ?? initial, (value: unknown) => state.set(key, value)];
  }
  function jsx(type: unknown, props: { children?: unknown; label?: string; onPress?: () => void }) {
    if (props.label === "All projects +") open = props.onPress;
    if (typeof props.children === "string") labels.push(props.children);
    return { type, props };
  }
  const any: unknown = new Proxy(() => undefined, { get: (_target, key) => key === Symbol.toPrimitive ? () => "" : any });
  const stubs: Record<string, unknown> = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react": { useState, useEffect: () => {}, useRef: (current: unknown) => ({ current }), useMemo: (make: () => unknown) => make() },
    "@tanstack/react-query": {
      useQuery: (query: Query) => {
        queries.push(query);
        return query.queryKey[1] === "snapshot" ? { data } : { isLoading: query.enabled === true };
      },
      useMutation: () => ({}), useQueryClient: () => ({}),
    },
    "@getpaseo/plugin/client": { useRpc: () => (input: unknown) => input, useWorkspace: () => "/project", useAgent: () => "claude" },
    "../shared/projects": await import("../shared/projects.ts"),
    "./configuration": { hasUnsaved: () => false },
  };
  const exports = {} as Record<string, (value: unknown) => unknown>;
  runInNewContext(`${compiled}\nexports.target = ${component};`, { exports, console, require: (name: string) => stubs[name] ?? any });
  exports.target(props);
  if (openPicker) {
    assert.ok(open);
    open();
    index = 0;
    queries.length = 0;
    labels.length = 0;
    exports.target(props);
  }
  return { queries, labels };
}

const theme = { colors: {} };
// The compiled component builds its input in another realm, so compare plain copies.
const input = (query: Query) => ({ ...(query.queryFn() as object) });
const panel = (cwd: string | undefined, connected: boolean, openPicker = false) => queriesOf("main.tsx", "Dashboard",
  { theme, layout: { compact: false }, cwd }, { connected, events: [], stats: {}, updatedAt: "2026-01-01T00:00:00Z" }, openPicker);

test("the picker only says loading while requesting projects", async () => {
  const offline = await panel(undefined, false, true);
  assert.ok(offline.labels.includes("Connect be-concise"));
  assert.ok(!offline.labels.includes("Loading projects…"));
  assert.ok((await panel(undefined, true, true)).labels.includes("Loading projects…"));
});

test("the activity panel polls without the project list and loads the list once a minute", async () => {
  const { queries: [activity, list] } = await panel(undefined, true);
  assert.equal(activity.refetchInterval, 2000);
  assert.deepEqual(input(activity), { projects: false });
  assert.deepEqual([...list.queryKey], ["concise", "projects"]);
  assert.equal(list.refetchInterval, 60_000);
  assert.deepEqual(input(list), { summary: true, projects: true });
  assert.equal(list.enabled, true);
  assert.equal((await panel(undefined, false)).queries[1].enabled, false);
});

test("a workspace panel never asks for the project list", async () => {
  const { queries: [activity, list] } = await panel("/project", true);
  assert.deepEqual(input(activity), { cwd: "/project", projects: false });
  assert.equal(list.enabled, false);
});

test("the composer popover polls without the project list", async () => {
  const { queries: [activity] } = await queriesOf("composer.tsx", "ConciseAgentContent", { theme, workspaceId: "w", agentId: "a", onOpenDetails() {} });
  assert.equal(activity.refetchInterval, 3000);
  assert.deepEqual(input(activity), { cwd: "/project", projects: false });
});
