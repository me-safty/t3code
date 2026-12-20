import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  type AddOnEntry,
  type AddOnsSetup,
  AddOnsSetupSchema,
  type AddOnsState,
  buildApplyPrompt,
  buildPendingCliCommands,
  type CatalogPlugin,
  findPlaceOverlaps,
  hasPendingAddOnChanges,
  joinHostPath,
  sameAddOnsConfig,
  shellQuote,
  useAddOnsData,
} from "../../state/addons";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import * as Schema from "effect/Schema";

const DOT_COLORS = [
  "var(--info)",
  "var(--success)",
  "var(--warning)",
  "var(--primary)",
  "var(--destructive)",
  "var(--foreground)",
] as const;

const DraftSetupSchema = Schema.NullOr(AddOnsSetupSchema);

const FALLBACK_CATALOG: readonly CatalogPlugin[] = [
  {
    name: "thread-bar",
    displayName: msg("Thread bar"),
    description: msg("28px status strip under each thread; details box starts closed."),
    repo: "https://github.com/me-safty/t3code.git",
    commit: "2a92bcec7e257fe739b4fcb1c768ca0566bf26ee",
    baseTag: "v0.1.18-nightly.20261219.6465",
    places: ["thread-footer", "thread-details-panel"],
  },
  {
    name: "compact-sidebar",
    displayName: msg("Compact sidebar"),
    description: msg("Tighter sidebar menu button and thread row padding."),
    repo: "https://github.com/me-safty/t3code.git",
    commit: "9c747eac546bf6869f2b70d02e2eeb63179b9411",
    baseTag: "v0.1.18-nightly.20261219.6465",
    places: ["sidebar-rows"],
  },
];

async function sendKeepCallback(
  callbackUrl: string,
  action: "keep" | "undo",
  token: string,
): Promise<boolean> {
  try {
    const res = await fetch(callbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function AddOnsKeepBanner() {
  const gt = useGT();
  const { host, state, refresh } = useAddOnsData();
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<{
    readonly buildId: string | null;
    readonly text: string;
  } | null>(null);

  const pending = state.status === "pending-keep" && state.expiresAt !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the Keep countdown in step with the wall-clock timer while pending.
  useEffect(() => {
    if (!pending) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [pending]);

  if (!pending || !host.environmentId || !host.pluginsDir) return null;
  const secondsLeft = Math.max(0, Math.ceil(((state.expiresAt ?? now) - now) / 1000));
  const fallbackMessage =
    fallbackNotice && fallbackNotice.buildId === state.buildId ? fallbackNotice.text : null;

  const updateState = async (nextStatus: "kept" | "undo-requested") => {
    if (!host.environmentId || !host.pluginsDir) return;
    setBusy(true);
    setFallbackNotice(null);
    const action = nextStatus === "kept" ? "keep" : "undo";

    if (state.callbackUrl) {
      const ok = await sendKeepCallback(state.callbackUrl, action, state.callbackToken ?? "");
      if (ok) {
        setBusy(false);
        refresh();
        return;
      }
    }

    const next: AddOnsState = {
      ...state,
      status: nextStatus,
      expiresAt: nextStatus === "kept" ? null : state.expiresAt,
      ...(nextStatus === "kept" ? { keptAt: Date.now() } : {}),
    };
    const result = await writeFile({
      environmentId: host.environmentId,
      input: {
        cwd: host.pluginsDir,
        relativePath: "state.json",
        contents: `${JSON.stringify(next, null, 2)}\n`,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      const cli = host.cliPath ?? "t3-plugins";
      const cmd = host.cliPath ? `node ${shellQuote(cli)} ${action}` : `t3-plugins ${action}`;
      let copied = false;
      try {
        await navigator.clipboard.writeText(cmd);
        copied = true;
      } catch {
        copied = false;
      }
      setFallbackNotice({
        buildId: state.buildId,
        text: copied
          ? gt`Could not save directly. Copied "${{ cmd }}" to clipboard; run it in terminal.`
          : gt`Could not save directly. Run "${{ cmd }}" in terminal.`,
      });
      return;
    }
    refresh();
  };

  return createPortal(
    <div
      role="alertdialog"
      aria-label={gt`Keep add-on setup`}
      className="fixed right-4 bottom-4 z-100 flex max-w-md flex-col gap-2 rounded-lg border border-border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg"
    >
      <div className="flex flex-wrap items-center gap-3">
        <span>
          <T>
            Keep this setup? Going back in{" "}
            <strong>
              <Var>{secondsLeft}</Var> s
            </strong>
          </T>
        </span>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void updateState("undo-requested")}
          >
            <T>Go back</T>
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void updateState("kept")}>
            <T>Keep</T>
          </Button>
        </div>
      </div>
      {fallbackMessage ? <p className="text-xs text-muted-foreground">{fallbackMessage}</p> : null}
    </div>,
    document.body,
  );
}

const BASE_LAYER_NAME = "addons-manager";

function withoutBaseLayer(setup: AddOnsSetup): AddOnsSetup {
  return setup.addOns.some((entry) => entry.name === BASE_LAYER_NAME)
    ? { ...setup, addOns: setup.addOns.filter((entry) => entry.name !== BASE_LAYER_NAME) }
    : setup;
}

export function AddOnsSettingsPanel() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const {
    host,
    setup: rawDiskSetup,
    state,
    catalog,
    latestBaseLayer,
    withdrawn,
    refresh,
  } = useAddOnsData();
  const [rawDraftSetup, setDraftSetup] = useLocalStorage(
    "t3code:addons:draft",
    null,
    DraftSetupSchema,
  );
  const diskSetup = withoutBaseLayer(rawDiskSetup);
  const draftSetup = rawDraftSetup ? withoutBaseLayer(rawDraftSetup) : null;
  const setup = draftSetup && !sameAddOnsConfig(draftSetup, diskSetup) ? draftSetup : diskSetup;
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);

  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const [commit, setCommit] = useState("");
  const [baseTag, setBaseTag] = useState(state.t3Tag ?? "v0.1.18-nightly.20261219.6465");
  const [placesInput, setPlacesInput] = useState("");

  const overlaps = findPlaceOverlaps(setup.addOns);
  const pendingChanges =
    !sameAddOnsConfig(setup, diskSetup) || hasPendingAddOnChanges(setup, state);
  const cliPath = host.cliPath ?? "cli/index.mjs";
  const usingFallbackCatalog = catalog.length === 0;
  const catalogEntries = usingFallbackCatalog ? FALLBACK_CATALOG : catalog;
  const catalogByName = new Map(catalogEntries.map((item) => [item.name, item]));
  const outdatedAddOns = setup.addOns.filter((entry) => {
    const latest = catalogByName.get(entry.name);
    return latest !== undefined && latest.commit !== entry.commit;
  });
  const baseLayerOutdated =
    latestBaseLayer !== null &&
    state.baseLayer !== undefined &&
    state.baseLayer !== null &&
    latestBaseLayer.commit !== state.baseLayer.commit;

  const persistSetup = async (nextSetup: AddOnsSetup): Promise<boolean> => {
    setError(null);
    setDraftSetup(sameAddOnsConfig(nextSetup, diskSetup) ? null : nextSetup);
    if (!host.environmentId || !host.pluginsDir) {
      setNotice(gt`Changes saved locally. Press Apply changes to save and rebuild.`);
      return true;
    }
    setSaving(true);
    const result = await writeFile({
      environmentId: host.environmentId,
      input: {
        cwd: host.pluginsDir,
        relativePath: "setup.json",
        contents: `${JSON.stringify(nextSetup, null, 2)}\n`,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      setNotice(
        sameAddOnsConfig(nextSetup, diskSetup)
          ? null
          : gt`Changes queued locally. Press Apply changes to save and rebuild.`,
      );
      return true;
    }
    setDraftSetup(null);
    setNotice(null);
    refresh();
    return true;
  };

  const toggleAddOn = (targetName: string, enabled: boolean) => {
    void persistSetup({
      ...setup,
      addOns: setup.addOns.map((entry) =>
        entry.name === targetName ? { ...entry, enabled } : entry,
      ),
    });
  };

  const removeAddOn = (targetName: string) => {
    void persistSetup({
      ...setup,
      addOns: setup.addOns.filter((entry) => entry.name !== targetName),
    });
  };

  const moveAddOn = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= setup.addOns.length) return;
    const next = [...setup.addOns];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(nextIndex, 0, moved);
    void persistSetup({ ...setup, addOns: next });
  };

  const addCustomAddOn = async () => {
    const cleanName = name.trim();
    const cleanRepo = repo.trim();
    const cleanCommit = commit.trim();
    const cleanTag = baseTag.trim();
    if (!cleanName || !cleanRepo || !cleanCommit || !cleanTag) {
      setError(gt`Enter name, repo, commit, and base tag.`);
      return;
    }
    const entry: AddOnEntry = {
      name: cleanName,
      repo: cleanRepo,
      commit: cleanCommit,
      baseTag: cleanTag,
      places: placesInput
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
      enabled: true,
      allowUnapproved: true,
    };
    const exists = setup.addOns.some((item) => item.name === cleanName);
    const addOns = exists
      ? setup.addOns.map((item) => (item.name === cleanName ? entry : item))
      : [...setup.addOns, entry];
    if (await persistSetup({ ...setup, addOns })) {
      setName("");
      setRepo("");
      setCommit("");
      setPlacesInput("");
      setBrowseOpen(false);
    }
  };

  const openApplyThread = () => {
    if (!host.cliPath || !host.appDir) return;
    const prompt = buildApplyPrompt(host.cliPath, host.appDir, diskSetup, setup);
    void navigate({
      href: `/new?${new URLSearchParams({ prompt }).toString()}`,
    });
  };

  const copyCommand = async () => {
    const pending = buildPendingCliCommands(cliPath, diskSetup, setup);
    const command = [...pending, `node ${shellQuote(cliPath)} apply --wait --json`].join(" && ");
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(gt`Clipboard access is unavailable.`);
    }
  };

  const openAddCatalogThread = (plugin: CatalogPlugin) => {
    if (!host.cliPath || !host.appDir) return;
    const addCmd = `node ${shellQuote(host.cliPath)} add ${shellQuote(plugin.name)}`;
    const applyCmd = `node ${shellQuote(host.cliPath)} apply --wait --json`;
    const prompt = [
      `Add ${plugin.name}:`,
      `\`${addCmd} && ${applyCmd}\``,
      joinHostPath(host.appDir, "prompts", "apply.md"),
      joinHostPath(host.appDir, "prompts", "fix-clash.md"),
    ].join("\n");
    void navigate({
      href: `/new?${new URLSearchParams({ prompt }).toString()}`,
    });
  };

  const openUpdateThread = (targetName?: string) => {
    if (!host.cliPath || !host.appDir) return;
    const updateCmd = targetName
      ? `node ${shellQuote(host.cliPath)} update ${shellQuote(targetName)}`
      : `node ${shellQuote(host.cliPath)} update`;
    const applyCmd = `node ${shellQuote(host.cliPath)} apply --wait --json`;
    const heading = targetName ? `Update ${targetName}:` : "Update my T3 Code plugins:";
    const prompt = [
      heading,
      `\`${updateCmd} && ${applyCmd}\``,
      joinHostPath(host.appDir, "prompts", "apply.md"),
      joinHostPath(host.appDir, "prompts", "fix-clash.md"),
    ].join("\n");
    void navigate({
      href: `/new?${new URLSearchParams({ prompt }).toString()}`,
    });
  };

  return (
    <SettingsPageContainer>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            <T>Add-ons</T>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <T>Combine custom frontend add-ons into one build.</T>
          </p>
        </div>
        {state.t3Tag ? (
          <Badge variant="outline">
            <Var>{state.t3Tag}</Var> · <Var>{state.status}</Var>
          </Badge>
        ) : null}
      </div>

      {error ? (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
          <span>{error}</span>
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          className="mb-4 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
        >
          {notice}
        </div>
      ) : null}

      <SettingsSection
        title={gt`Installed add-ons`}
        description={
          pendingChanges
            ? gt`You have unapplied changes. Press Apply changes to rebuild.`
            : gt`Toggles apply in order from top to bottom.`
        }
      >
        <div className="divide-y divide-border">
          {setup.addOns.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">
              <T>No add-ons added yet. Open Browse add-ons to add one.</T>
            </p>
          ) : (
            setup.addOns.map((addOn, index) => {
              const placeConflicts = overlaps.get(addOn.name);
              const withdrawnWarning = withdrawn.get(addOn.name);
              const latestCatalog = catalogByName.get(addOn.name);
              const hasUpdate =
                latestCatalog !== undefined && latestCatalog.commit !== addOn.commit;
              const dotColor = DOT_COLORS[index % DOT_COLORS.length];
              return (
                <div key={addOn.name} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span
                    className="size-3 shrink-0 rounded-sm"
                    style={{ backgroundColor: dotColor }}
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{addOn.name}</span>
                      <span className="font-mono text-2xs text-muted-foreground">
                        {addOn.commit.slice(0, 10)}
                      </span>
                      {hasUpdate ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={saving || !host.cliPath}
                          onClick={() => openUpdateThread(addOn.name)}
                        >
                          <RefreshCwIcon className="size-3" aria-hidden />
                          <T>Update</T>
                        </Button>
                      ) : null}
                      {withdrawnWarning ? (
                        <Badge variant="destructive">
                          <T>Withdrawn</T>: <Var>{withdrawnWarning.reason}</Var>
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {addOn.places.length > 0 ? addOn.places.join(", ") : gt`No places declared`}
                      {placeConflicts
                        ? ` · ${Array.from(placeConflicts.entries())
                            .map(
                              ([place, others]) =>
                                gt`${{ place }} also changed by ${{ others: others.join(", ") }}`,
                            )
                            .join("; ")}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={saving || index === 0}
                      aria-label={gt`Move ${{ name: addOn.name }} up`}
                      onClick={() => moveAddOn(index, -1)}
                    >
                      <ArrowUpIcon className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={saving || index === setup.addOns.length - 1}
                      aria-label={gt`Move ${{ name: addOn.name }} down`}
                      onClick={() => moveAddOn(index, 1)}
                    >
                      <ArrowDownIcon className="size-3.5" aria-hidden />
                    </Button>
                    <Switch
                      checked={addOn.enabled}
                      disabled={saving}
                      aria-label={gt`Toggle ${{ name: addOn.name }}`}
                      onCheckedChange={(checked) => toggleAddOn(addOn.name, checked)}
                    />
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={saving}
                      aria-label={gt`Remove ${{ name: addOn.name }}`}
                      onClick={() => removeAddOn(addOn.name)}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setBrowseOpen((open) => !open)}>
              <PlusIcon className="size-3.5" aria-hidden />
              <T>Browse add-ons</T>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void copyCommand()}>
              {copied ? (
                <CheckIcon className="size-3.5" aria-hidden />
              ) : (
                <CopyIcon className="size-3.5" aria-hidden />
              )}
              {copied ? <T>Copied</T> : <T>Copy command</T>}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            {outdatedAddOns.length > 0 || baseLayerOutdated ? (
              <Button
                size="sm"
                variant="outline"
                disabled={saving || !host.cliPath}
                onClick={() => openUpdateThread()}
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
                <T>Update all</T>
              </Button>
            ) : null}
            <Button size="sm" disabled={saving || !host.cliPath} onClick={openApplyThread}>
              <T>Apply changes</T>
            </Button>
          </div>
        </div>
      </SettingsSection>

      {browseOpen ? (
        <SettingsSection
          title={gt`Add an add-on`}
          description={gt`Pick from the t3-plugins registry on GitHub or enter any git repo and commit.`}
        >
          <div className="divide-y divide-border">
            {catalogEntries
              .filter(
                (plugin) =>
                  plugin.name !== BASE_LAYER_NAME &&
                  !setup.addOns.some((item) => item.name === plugin.name),
              )
              .map((plugin) => (
                <div
                  key={plugin.name}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {usingFallbackCatalog && plugin.displayName
                        ? m(plugin.displayName)
                        : (plugin.displayName ?? plugin.name)}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {usingFallbackCatalog && plugin.description
                        ? m(plugin.description)
                        : (plugin.description ?? plugin.name)}
                      {plugin.places.length > 0 ? ` (${plugin.places.join(", ")})` : ""}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => openAddCatalogThread(plugin)}>
                    <T>Add</T>
                  </Button>
                </div>
              ))}

            <div className="grid gap-3 px-4 py-4 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-medium">
                <T>Name</T>
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="my-plugin"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium">
                <T>Repo URL or path</T>
                <Input
                  value={repo}
                  onChange={(event) => setRepo(event.target.value)}
                  placeholder="https://github.com/user/t3code.git"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium">
                <T>Commit SHA</T>
                <Input
                  value={commit}
                  onChange={(event) => setCommit(event.target.value)}
                  placeholder="abc1234"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium">
                <T>Base tag</T>
                <Input value={baseTag} onChange={(event) => setBaseTag(event.target.value)} />
              </label>
              <label className="grid gap-1 text-xs font-medium sm:col-span-2">
                <T>Places</T>
                <Input
                  value={placesInput}
                  onChange={(event) => setPlacesInput(event.target.value)}
                  placeholder="sidebar-rows, thread-footer"
                />
              </label>
              <div className="sm:col-span-2">
                <Button size="sm" disabled={saving} onClick={() => void addCustomAddOn()}>
                  <T>Save add-on</T>
                </Button>
              </div>
            </div>
          </div>
        </SettingsSection>
      ) : null}

      {state.baseLayer ? (
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2 font-mono text-2xs text-muted-foreground">
          <span>
            <T>
              Add-ons manager <Var>{state.baseLayer.commit.slice(0, 10)}</Var> · built in
            </T>
          </span>
          {baseLayerOutdated && latestBaseLayer ? (
            <Button
              size="xs"
              variant="outline"
              disabled={saving || !host.cliPath}
              onClick={() => openUpdateThread(BASE_LAYER_NAME)}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>
                Update to <Var>{latestBaseLayer.commit.slice(0, 10)}</Var>
              </T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </SettingsPageContainer>
  );
}
