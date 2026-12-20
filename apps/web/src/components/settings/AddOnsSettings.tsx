import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  PlusIcon,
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
  findPlaceOverlaps,
  hasPendingAddOnChanges,
  joinHostPath,
  sameAddOnsConfig,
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

interface PresetAddOn {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly places: readonly string[];
}

const KNOWN_PRESETS: readonly PresetAddOn[] = [
  {
    name: "thread-bar",
    label: msg("Thread bar"),
    description: msg("28px status strip under each thread; details box starts closed."),
    places: ["thread-footer", "thread-details-panel"],
  },
  {
    name: "compact-sidebar",
    label: msg("Compact sidebar"),
    description: msg("Tighter sidebar menu button and thread row padding."),
    places: ["sidebar-rows"],
  },
];

export function AddOnsKeepBanner() {
  const gt = useGT();
  const { host, state, refresh } = useAddOnsData();
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  const pending = state.status === "pending-keep" && state.expiresAt !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the Keep countdown in step with the wall-clock timer while pending.
  useEffect(() => {
    if (!pending) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [pending]);

  if (!pending || !host.environmentId || !host.frontendsDir) return null;
  const secondsLeft = Math.max(0, Math.ceil(((state.expiresAt ?? now) - now) / 1000));

  const updateState = async (nextStatus: "kept" | "undo-requested") => {
    if (!host.environmentId || !host.frontendsDir) return;
    setBusy(true);
    const next: AddOnsState = {
      ...state,
      status: nextStatus,
      expiresAt: nextStatus === "kept" ? null : state.expiresAt,
      ...(nextStatus === "kept" ? { keptAt: Date.now() } : {}),
    };
    const result = await writeFile({
      environmentId: host.environmentId,
      input: {
        cwd: host.frontendsDir,
        relativePath: "state.json",
        contents: `${JSON.stringify(next, null, 2)}\n`,
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && host.homeDirectory) {
      const cli = joinHostPath(host.homeDirectory, "code", "t3-frontends", "cli", "index.mjs");
      const action = nextStatus === "kept" ? "keep" : "undo";
      try {
        await navigator.clipboard.writeText(`node '${cli}' ${action}`);
      } catch {
        // Ignore clipboard failure when host denies access.
      }
      return;
    }
    refresh();
  };

  return createPortal(
    <div
      role="alertdialog"
      aria-label={gt`Keep add-on setup`}
      className="fixed right-4 bottom-4 z-100 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg"
    >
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
  const { host, setup: rawDiskSetup, state, withdrawn, refresh } = useAddOnsData();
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
  const [baseTag, setBaseTag] = useState("v0.1.18-nightly.20261219.6465");
  const [placesInput, setPlacesInput] = useState("");

  const overlaps = findPlaceOverlaps(setup.addOns);
  const pendingChanges =
    !sameAddOnsConfig(setup, diskSetup) || hasPendingAddOnChanges(setup, state);
  const cliPath = host.homeDirectory
    ? joinHostPath(host.homeDirectory, "code", "t3-frontends", "cli", "index.mjs")
    : "cli/index.mjs";

  const persistSetup = async (nextSetup: AddOnsSetup): Promise<boolean> => {
    setError(null);
    setDraftSetup(sameAddOnsConfig(nextSetup, diskSetup) ? null : nextSetup);
    if (!host.environmentId || !host.frontendsDir) {
      setNotice(gt`Changes saved locally. Press Apply changes to save and rebuild.`);
      return true;
    }
    setSaving(true);
    const result = await writeFile({
      environmentId: host.environmentId,
      input: {
        cwd: host.frontendsDir,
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
    if (!host.homeDirectory) return;
    const prompt = buildApplyPrompt(host.homeDirectory, diskSetup, setup);
    void navigate({
      href: `/new?${new URLSearchParams({ prompt }).toString()}`,
    });
  };

  const copyCommand = async () => {
    const pending = buildPendingCliCommands(cliPath, diskSetup, setup);
    const command = [...pending, `node '${cliPath}' apply --wait --json`].join(" && ");
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(gt`Clipboard access is unavailable.`);
    }
  };

  const openAddPresetThread = (presetName: string) => {
    if (!host.homeDirectory) return;
    const prompt = [
      `Add ${presetName}:`,
      `\`node ${cliPath} add ${presetName} && node ${cliPath} apply --wait --json\``,
      joinHostPath(host.homeDirectory, "code", "t3-frontends", "prompts", "apply.md"),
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
          <Button size="sm" disabled={saving || !host.homeDirectory} onClick={openApplyThread}>
            <T>Apply changes</T>
          </Button>
        </div>
      </SettingsSection>

      {browseOpen ? (
        <SettingsSection
          title={gt`Add an add-on`}
          description={gt`Pick from your local registry or enter a git repo and commit.`}
        >
          <div className="divide-y divide-border">
            {KNOWN_PRESETS.filter(
              (preset) => !setup.addOns.some((item) => item.name === preset.name),
            ).map((preset) => (
              <div
                key={preset.name}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{m(preset.label)}</div>
                  <p className="text-xs text-muted-foreground">
                    {m(preset.description)} ({preset.places.join(", ")})
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openAddPresetThread(preset.name)}
                >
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
                  placeholder="my-addon"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium">
                <T>Repo path or URL</T>
                <Input
                  value={repo}
                  onChange={(event) => setRepo(event.target.value)}
                  placeholder="/path/to/repo"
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
        <p className="mt-4 text-right font-mono text-2xs text-muted-foreground">
          <T>
            Add-ons manager <Var>{state.baseLayer.commit.slice(0, 10)}</Var> · built in
          </T>
        </p>
      ) : null}
    </SettingsPageContainer>
  );
}
