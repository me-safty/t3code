import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { useEffect, useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { usePrimaryEnvironmentId } from "./environments";
import { useFilesystemReadAccess } from "./filesystem";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

export const DEFAULT_REGISTRY_REPO = "me-safty/t3-plugins";

export const AddOnEntrySchema = Schema.Struct({
  name: Schema.String,
  repo: Schema.String,
  commit: Schema.String,
  baseTag: Schema.String,
  places: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  allowUnapproved: Schema.optionalKey(Schema.Boolean),
});
export type AddOnEntry = typeof AddOnEntrySchema.Type;

export const CatalogPluginSchema = Schema.Struct({
  name: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
  repo: Schema.String,
  commit: Schema.String,
  baseTag: Schema.String,
  places: Schema.Array(Schema.String),
});
export type CatalogPlugin = typeof CatalogPluginSchema.Type;

export const CatalogIndexSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  baseLayer: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String,
      commit: Schema.String,
      baseTag: Schema.optionalKey(Schema.String),
    }),
  ),
  plugins: Schema.Array(CatalogPluginSchema),
});
export type CatalogIndex = typeof CatalogIndexSchema.Type;

const SavedAnswerSchema = Schema.Struct({
  kind: Schema.String,
  participants: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      commit: Schema.String,
    }),
  ),
  place: Schema.optionalKey(Schema.NullOr(Schema.String)),
  file: Schema.optionalKey(Schema.NullOr(Schema.String)),
  answer: Schema.String,
  resolutionFile: Schema.optionalKey(Schema.NullOr(Schema.String)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  savedAt: Schema.optionalKey(Schema.String),
});

export const AddOnsSetupSchema = Schema.Struct({
  version: Schema.Number,
  t3Repo: Schema.NullOr(Schema.String),
  cliPath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  registryRepo: Schema.optionalKey(Schema.NullOr(Schema.String)),
  addOns: Schema.Array(AddOnEntrySchema),
  answers: Schema.Array(SavedAnswerSchema),
});
export type AddOnsSetup = typeof AddOnsSetupSchema.Type;

const LayerRefSchema = Schema.Struct({ name: Schema.String, commit: Schema.String });

export const AddOnsStateSchema = Schema.Struct({
  status: Schema.String,
  buildId: Schema.NullOr(Schema.String),
  previousBuildId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  previousBaseLayer: Schema.optionalKey(Schema.NullOr(LayerRefSchema)),
  previousAddOns: Schema.optionalKey(Schema.Array(LayerRefSchema)),
  hasPrevious: Schema.optionalKey(Schema.Boolean),
  t3Tag: Schema.NullOr(Schema.String),
  baseLayer: Schema.optionalKey(Schema.NullOr(LayerRefSchema)),
  addOns: Schema.Array(LayerRefSchema),
  appliedAt: Schema.NullOr(Schema.Number),
  expiresAt: Schema.NullOr(Schema.Number),
  keptAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  rolledBackAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  rollbackReason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  callbackUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  callbackToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type AddOnsState = typeof AddOnsStateSchema.Type;

const WithdrawnItemSchema = Schema.Union([
  Schema.String,
  Schema.Struct({
    name: Schema.String,
    reason: Schema.optionalKey(Schema.String),
    recommendation: Schema.optionalKey(Schema.String),
  }),
]);
export const WithdrawnListSchema = Schema.Array(WithdrawnItemSchema);

export interface WithdrawnWarning {
  readonly name: string;
  readonly reason: string;
}

const decodeSetup = Schema.decodeUnknownOption(Schema.fromJsonString(AddOnsSetupSchema));
const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(AddOnsStateSchema));
const decodeWithdrawn = Schema.decodeUnknownOption(Schema.fromJsonString(WithdrawnListSchema));
const decodeCatalog = Schema.decodeUnknownOption(Schema.fromJsonString(CatalogIndexSchema));

export const EMPTY_SETUP: AddOnsSetup = {
  version: 1,
  t3Repo: null,
  addOns: [],
  answers: [],
};

export const EMPTY_STATE: AddOnsState = {
  status: "idle",
  buildId: null,
  t3Tag: null,
  addOns: [],
  appliedAt: null,
  expiresAt: null,
};

const addOnsFileQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "settings:add-ons-file",
  tag: WS_METHODS.projectsReadFile,
  staleTimeMs: 1_000,
  refreshIntervalMs: 1_500,
  idleTtlMs: 0,
});

export function joinHostPath(base: string, ...parts: readonly string[]): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const trimmedBase = base.replace(/[\\/]+$/, "");
  const cleanParts = parts.map((part) => part.replace(/^[\\/]+|[\\/]+$/g, ""));
  return [trimmedBase, ...cleanParts].join(sep);
}

function resolveAppRootFromCliPath(cliPath: string): string {
  const normalized = cliPath.replace(/[\\/]+$/, "");
  const match = normalized.match(/^(.*)[\\/]cli[\\/][^\\/]+$/);
  return match?.[1] ?? normalized;
}

const IDLE_CONFIG_ATOM = Atom.make(null).pipe(Atom.withLabel("settings:add-ons:idle-config"));

export function useAddOnsHost() {
  const environmentId = usePrimaryEnvironmentId();
  const config = useAtomValue(
    environmentId ? serverEnvironment.configValueAtom(environmentId) : IDLE_CONFIG_ATOM,
  );
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const homeDirectory = environmentId ? (config?.homeDirectory ?? null) : null;
  const pluginsDir = homeDirectory ? joinHostPath(homeDirectory, ".t3-plugins") : null;
  const defaultAppDir = pluginsDir ? joinHostPath(pluginsDir, "app") : null;
  const defaultCliPath = defaultAppDir ? joinHostPath(defaultAppDir, "cli", "index.mjs") : null;
  const setupPath = pluginsDir ? joinHostPath(pluginsDir, "setup.json") : null;
  const statePath = pluginsDir ? joinHostPath(pluginsDir, "state.json") : null;
  const localWithdrawnPath = defaultAppDir
    ? joinHostPath(defaultAppDir, "registry", "withdrawn.json")
    : null;
  const localCatalogPath = defaultAppDir
    ? joinHostPath(defaultAppDir, "registry", "index.json")
    : null;
  return {
    environmentId,
    canReadFiles,
    homeDirectory,
    pluginsDir,
    defaultAppDir,
    defaultCliPath,
    setupPath,
    statePath,
    localWithdrawnPath,
    localCatalogPath,
  };
}

export function useAddOnsData() {
  const host = useAddOnsHost();
  const read = (filePath: string | null) =>
    host.environmentId && host.canReadFiles && host.pluginsDir && filePath
      ? addOnsFileQuery({
          environmentId: host.environmentId,
          input: { cwd: host.pluginsDir, relativePath: filePath, allowMissing: true },
        })
      : null;

  const setupQuery = useEnvironmentQuery(read(host.setupPath));
  const stateQuery = useEnvironmentQuery(read(host.statePath));
  const withdrawnQuery = useEnvironmentQuery(read(host.localWithdrawnPath));
  const catalogQuery = useEnvironmentQuery(read(host.localCatalogPath));

  const setup = Option.getOrElse(decodeSetup(setupQuery.data?.contents), () => EMPTY_SETUP);
  const state = Option.getOrElse(decodeState(stateQuery.data?.contents), () => EMPTY_STATE);
  const withdrawnRaw = Option.getOrElse(decodeWithdrawn(withdrawnQuery.data?.contents), () => []);
  const localCatalog = Option.getOrElse(
    decodeCatalog(catalogQuery.data?.contents),
    (): CatalogIndex => ({ plugins: [] }),
  );

  const registryRepo = setup.registryRepo ?? DEFAULT_REGISTRY_REPO;
  const [remoteCatalog, setRemoteCatalog] = useState<CatalogIndex | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches the live GitHub plugin catalog for the configured registry repo.
  useEffect(() => {
    let cancelled = false;
    const url = `https://raw.githubusercontent.com/${registryRepo}/main/registry/index.json`;
    void fetch(url)
      .then((res) => (res.ok ? res.text() : null))
      .then((text) => {
        if (cancelled || !text) return;
        const parsed = decodeCatalog(text);
        if (Option.isSome(parsed)) {
          setRemoteCatalog(parsed.value);
        }
      })
      .catch(() => {
        // Offline or blocked; fall back to local catalog.
      });
    return () => {
      cancelled = true;
    };
  }, [registryRepo]);

  const withdrawn = new Map<string, WithdrawnWarning>();
  for (const item of withdrawnRaw) {
    if (typeof item === "string") {
      withdrawn.set(item, { name: item, reason: "Withdrawn from registry" });
    } else {
      withdrawn.set(item.name, {
        name: item.name,
        reason: item.reason ?? "Withdrawn from registry",
      });
    }
  }

  const cliPath = setup.cliPath ?? host.defaultCliPath;
  const appDir = cliPath ? resolveAppRootFromCliPath(cliPath) : host.defaultAppDir;
  const catalog =
    remoteCatalog && remoteCatalog.plugins.length > 0
      ? remoteCatalog.plugins
      : localCatalog.plugins;
  const latestBaseLayer = remoteCatalog?.baseLayer ?? localCatalog.baseLayer ?? null;

  return {
    host: { ...host, cliPath, appDir, registryRepo },
    setup,
    setupExists: setupQuery.data?.exists !== false && setupQuery.data?.contents !== undefined,
    state,
    catalog,
    latestBaseLayer,
    withdrawn,
    refresh: () => {
      setupQuery.refresh();
      stateQuery.refresh();
      withdrawnQuery.refresh();
      catalogQuery.refresh();
    },
  };
}

export function findPlaceOverlaps(
  addOns: readonly AddOnEntry[],
): Map<string, Map<string, string[]>> {
  const ownersByPlace = new Map<string, string[]>();
  for (const addOn of addOns) {
    if (!addOn.enabled) continue;
    for (const place of addOn.places) {
      const owners = ownersByPlace.get(place) ?? [];
      if (!owners.includes(addOn.name)) owners.push(addOn.name);
      ownersByPlace.set(place, owners);
    }
  }
  const overlaps = new Map<string, Map<string, string[]>>();
  for (const addOn of addOns) {
    if (!addOn.enabled) continue;
    const perPlace = new Map<string, string[]>();
    for (const place of addOn.places) {
      const others = (ownersByPlace.get(place) ?? []).filter((name) => name !== addOn.name);
      if (others.length > 0) perPlace.set(place, others);
    }
    if (perPlace.size > 0) overlaps.set(addOn.name, perPlace);
  }
  return overlaps;
}

export function hasPendingAddOnChanges(setup: AddOnsSetup, state: AddOnsState): boolean {
  const desired = setup.addOns
    .filter((entry) => entry.enabled)
    .map((entry) => `${entry.name}@${entry.commit}`);
  const active = state.addOns.map((entry) => `${entry.name}@${entry.commit}`);
  if (desired.length !== active.length) return true;
  return desired.some((item, index) => item !== active[index]);
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildPendingCliCommands(
  cliPath: string,
  baseSetup: AddOnsSetup,
  desiredSetup: AddOnsSetup,
): string[] {
  const commands: string[] = [];
  const baseByName = new Map(baseSetup.addOns.map((entry) => [entry.name, entry]));
  const desiredByName = new Map(desiredSetup.addOns.map((entry) => [entry.name, entry]));

  for (const entry of baseSetup.addOns) {
    if (!desiredByName.has(entry.name)) {
      commands.push(`node ${shellQuote(cliPath)} remove ${shellQuote(entry.name)}`);
    }
  }

  for (const entry of desiredSetup.addOns) {
    const prev = baseByName.get(entry.name);
    const changedDefinition =
      !prev ||
      prev.repo !== entry.repo ||
      prev.commit !== entry.commit ||
      prev.baseTag !== entry.baseTag ||
      prev.places.join(",") !== entry.places.join(",");
    if (changedDefinition) {
      const parts = [
        `node ${shellQuote(cliPath)} add ${shellQuote(entry.name)}`,
        `--repo ${shellQuote(entry.repo)}`,
        `--commit ${shellQuote(entry.commit)}`,
        `--base-tag ${shellQuote(entry.baseTag)}`,
      ];
      if (entry.places.length > 0) parts.push(`--places ${shellQuote(entry.places.join(","))}`);
      if (entry.allowUnapproved) parts.push("--allow-unapproved");
      if (!entry.enabled) parts.push("--off");
      commands.push(parts.join(" "));
    } else if (prev.enabled !== entry.enabled) {
      commands.push(
        `node ${shellQuote(cliPath)} ${entry.enabled ? "on" : "off"} ${shellQuote(entry.name)}`,
      );
    }
  }

  const baseOrder = baseSetup.addOns
    .filter((entry) => desiredByName.has(entry.name))
    .map((entry) => entry.name)
    .join(",");
  const desiredOrder = desiredSetup.addOns
    .filter((entry) => baseByName.has(entry.name))
    .map((entry) => entry.name)
    .join(",");
  if (desiredSetup.addOns.length > 1 && baseOrder !== desiredOrder) {
    commands.push(
      `node ${shellQuote(cliPath)} order ${desiredSetup.addOns.map((entry) => shellQuote(entry.name)).join(" ")}`,
    );
  }

  return commands;
}

export function buildApplyPrompt(
  cliPath: string,
  appDir: string,
  baseSetup?: AddOnsSetup,
  desiredSetup?: AddOnsSetup,
): string {
  const applyPrompt = joinHostPath(appDir, "prompts", "apply.md");
  const clashPrompt = joinHostPath(appDir, "prompts", "fix-clash.md");
  const pending =
    baseSetup && desiredSetup ? buildPendingCliCommands(cliPath, baseSetup, desiredSetup) : [];
  const fullCommand = [...pending, `node ${shellQuote(cliPath)} apply --wait --json`].join(" && ");
  return ["Apply my T3 Code plugins:", `\`${fullCommand}\``, applyPrompt, clashPrompt].join("\n");
}

export function sameAddOnsConfig(a: AddOnsSetup, b: AddOnsSetup): boolean {
  if (a.addOns.length !== b.addOns.length) return false;
  return a.addOns.every((entry, index) => {
    const other = b.addOns[index];
    return (
      other !== undefined &&
      entry.name === other.name &&
      entry.repo === other.repo &&
      entry.commit === other.commit &&
      entry.baseTag === other.baseTag &&
      entry.enabled === other.enabled &&
      entry.places.join(",") === other.places.join(",")
    );
  });
}

export const WITHDRAWN_FALLBACK_REASON = msg("Withdrawn from registry");

export function useAddOnsTargetEnvironmentId(): EnvironmentId | null {
  return usePrimaryEnvironmentId();
}
