import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  resolveEnvironmentMachineKind,
  worstHostPressureLevel,
  type EnvironmentId,
  type HostPressureLevel,
  type HostResourcesSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  CpuIcon,
  GaugeIcon,
  GitBranchIcon,
  HammerIcon,
  LoaderIcon,
  PlusIcon,
  ServerIcon,
} from "lucide-react";
import { type ComponentProps, type ReactNode, use, useState, useSyncExternalStore } from "react";

import type { ComposerThreadTarget, DraftId } from "../../composerDraftStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShell,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironment, useEnvironments } from "../../state/environments";
import { useHeavyJobs } from "../../state/heavyQueue";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { vcsEnvironment, vcsStatusRevalidation } from "../../state/vcs";
import { buildThreadRouteParams } from "../../threadRoutes";
import { BranchToolbar } from "../BranchToolbar";
import type { EnvironmentOption } from "../BranchToolbar.logic";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import GitActionsControl from "../GitActionsControl";
import { resolveChangesTotals } from "../GitActionsControl.logic";
import { resolveDisplayedThreadPr, useThreadDisplayedPullRequest } from "../ThreadStatusIndicators";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { HiddenThreadContext } from "./backgroundThread";
import { DiffStatLabel } from "./DiffStatLabel";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsThreadIssueRows } from "./ThreadDetailsIssueRows";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { percentOf, summarizeHostStorage } from "./ThreadDetailsMachineLoad.logic";
import { ThreadDetailsThreadPrRows } from "./ThreadDetailsPrRows";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadServersPanel } from "./ThreadServersPanel";
import {
  limitValueColor,
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
  type UsageTone,
  useTightestLimit,
} from "./ThreadDetailsUsage";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-bar:machine-load:idle"));

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

const toneOf = (level: HostPressureLevel | undefined): UsageTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

function useThreadBarPolling(): boolean {
  const hiddenThread = use(HiddenThreadContext);
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  return !hiddenThread && documentVisible;
}

function useThreadBarMachineLoad(environmentId: EnvironmentId) {
  const pollingActive = useThreadBarPolling();
  const result = useAtomValue(
    pollingActive
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) return null;
  return {
    snapshot: sample,
    usedMemory: sample.totalMemoryBytes - sample.availableMemoryBytes,
    storage: summarizeHostStorage(sample),
    cpuTone:
      pressure === undefined
        ? null
        : toneOf(worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" })),
    memoryTone: toneOf(pressure?.memory),
    diskTone: toneOf(pressure?.disk),
  };
}

function contextWindowPercent(usage: ContextWindowSnapshot): number | null {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  return maxTokens !== null && usage.usedPercentage !== null
    ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
    : null;
}

function contextWindowTone(used: number | null): UsageTone {
  if (used === null || used < 80) return null;
  return used >= 90 ? "error" : "warning";
}

interface ThreadBarBlocks {
  readonly environment: ReactNode;
  readonly branch: ReactNode;
  readonly git: ReactNode;
  readonly servers: ReactNode;
  readonly relationships: ReactNode;
  readonly usage: ReactNode;
  readonly context: ReactNode;
  readonly machineLoad: ReactNode;
}

export interface ThreadBarHostProps {
  readonly threadRef: ScopedThreadRef;
  readonly project: EnvironmentProject | null;
  readonly offersGit: boolean;
  readonly folderIsRepo: boolean;
  readonly tracksFolders: boolean;
  readonly taskFolder: unknown;
  readonly gitCwd: string | null;
  readonly activeProjectName: string | undefined;
  readonly workspaceMutationId: string | null;
  readonly draftId?: DraftId | undefined;
  readonly composerTarget: ComposerThreadTarget;
  readonly availableEnvironments: readonly EnvironmentOption[];
  readonly onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
  readonly autoEnvironmentLabel?: string | undefined;
  readonly onAutoEnvironment?: (() => void) | undefined;
  readonly offersWorkspaceModes: boolean;
  readonly branchToolbarProps: Omit<
    ComponentProps<typeof BranchToolbar>,
    "layout" | "panelSection"
  >;
  readonly onOpenChanges?: (() => void) | undefined;
  readonly usage: ThreadDetailsUsageInput;
  readonly hasAgents: boolean;
}

export function ThreadBarHost(props: ThreadBarHostProps) {
  const showBranch = props.offersGit && props.folderIsRepo;
  const showPullRequests = !showBranch;
  const showGit =
    props.offersGit &&
    props.activeProjectName !== undefined &&
    (props.folderIsRepo || (!props.tracksFolders && props.taskFolder === null));
  const runContextProps = {
    layout: "panel" as const,
    availableEnvironments: props.availableEnvironments,
    ...(props.onEnvironmentChange ? { onEnvironmentChange: props.onEnvironmentChange } : {}),
    autoEnvironmentLabel: props.autoEnvironmentLabel,
    onAutoEnvironment: props.onAutoEnvironment,
    ...props.branchToolbarProps,
    showGitControls: props.offersWorkspaceModes,
  };
  const blocks: ThreadBarBlocks = {
    environment: (
      <>
        <BranchToolbar {...runContextProps} panelSection="machine" badgeWorkspaceMode={false} />
        <BranchToolbar {...runContextProps} panelSection="workspace" machineRowHidden={false} />
      </>
    ),
    branch:
      showBranch || showPullRequests ? (
        <>
          {showBranch ? (
            <BranchToolbar layout="panel" panelSection="branch" {...props.branchToolbarProps} />
          ) : null}
          {showPullRequests ? (
            <>
              <ThreadDetailsThreadPrRows
                threadRef={props.threadRef}
                project={props.project}
                composerTarget={props.composerTarget}
              />
              <ThreadDetailsThreadIssueRows threadRef={props.threadRef} />
            </>
          ) : null}
        </>
      ) : null,
    git:
      showGit && props.gitCwd ? (
        <GitActionsControl
          compact={false}
          showActions
          showChanges={props.folderIsRepo}
          gitCwd={props.gitCwd}
          name={props.activeProjectName ?? ""}
          workspaceMutationId={props.workspaceMutationId}
          activeThreadRef={props.threadRef}
          {...(props.draftId ? { draftId: props.draftId } : {})}
          {...(props.onOpenChanges ? { onOpenChanges: props.onOpenChanges } : {})}
        />
      ) : null,
    servers: !props.draftId ? (
      <ThreadServersPanel
        environmentId={props.threadRef.environmentId}
        threadId={props.threadRef.threadId}
      />
    ) : null,
    relationships: !props.draftId ? (
      <ThreadRelationshipsPanel
        environmentId={props.threadRef.environmentId}
        threadId={props.threadRef.threadId}
        showLineage
        showSideChats
      />
    ) : null,
    usage: (
      <ThreadDetailsUsage
        {...props.usage}
        environmentId={props.threadRef.environmentId}
        cwd={props.gitCwd}
      />
    ),
    context: props.usage.contextWindow ? (
      <ThreadDetailsContext usage={props.usage.contextWindow} />
    ) : null,
    machineLoad: <ThreadDetailsMachineLoad environmentId={props.threadRef.environmentId} />,
  };

  return (
    <ThreadBar
      key={scopedThreadKey(props.threadRef)}
      threadRef={props.threadRef}
      project={props.project}
      gitCwd={props.offersGit ? props.gitCwd : null}
      composerTarget={props.composerTarget}
      usage={props.usage}
      hasAgents={props.hasAgents}
      blocks={blocks}
    />
  );
}

interface ThreadBarProps {
  readonly threadRef: ScopedThreadRef;
  readonly project: EnvironmentProject | null;
  readonly gitCwd: string | null;
  readonly composerTarget: ComposerThreadTarget;
  readonly usage: ThreadDetailsUsageInput;
  readonly hasAgents: boolean;
  readonly blocks: ThreadBarBlocks;
}

const START_ITEMS = [
  { id: "machine", label: msg("Machine"), Item: MachineItem },
  { id: "branch", label: msg("Branch and changes"), Item: BranchItem },
  { id: "pullRequests", label: msg("Pull requests"), Item: PullRequestsItem },
  { id: "working", label: msg("Working threads"), Item: WorkingThreadsItem },
  { id: "servers", label: msg("Dev servers"), Item: ServersItem },
] as const;
const END_ITEMS = [
  { id: "usage", label: msg("Usage limit"), Item: UsageItem },
  { id: "context", label: msg("Context window"), Item: ContextItem },
  { id: "load", label: msg("CPU, memory, and disk"), Item: LoadItem },
  { id: "agents", label: msg("Agents"), Item: AgentsItem },
  { id: "heavy", label: msg("Heavy job queue"), Item: HeavyQueueItem },
] as const;

const HiddenItems = Schema.Array(Schema.String);

export function ThreadBar(props: ThreadBarProps) {
  const gt = useGT();
  const m = useMessages();
  const [hidden, setHidden] = useLocalStorage("t3code:thread-bar:hidden", [], HiddenItems);
  const shown = ({ id }: { readonly id: string }) => !hidden.includes(id);
  return (
    <footer
      aria-label={gt`Thread status`}
      className="@container h-7 shrink-0 border-t border-border/65"
    >
      <ScrollArea
        scrollFade
        hideScrollbars
        onWheel={({ deltaX, deltaY, currentTarget }) => {
          if (deltaX === 0) currentTarget.firstElementChild?.scrollBy({ left: deltaY });
        }}
      >
        <div className="flex h-full w-max min-w-full items-center gap-0.5 px-2">
          {START_ITEMS.filter(shown).map(({ id, label, Item }) => (
            <Item key={id} {...props} label={m(label)} />
          ))}
          <Menu>
            <SharedTooltipTrigger
              label={gt`Choose what the bar shows`}
              render={
                <MenuTrigger
                  render={
                    <Button
                      size="icon-micro"
                      variant="ghost-muted"
                      className="ms-1.5"
                      aria-label={gt`Choose what the bar shows`}
                    />
                  }
                />
              }
            >
              <PlusIcon aria-hidden />
            </SharedTooltipTrigger>
            <MenuPopup side="top" align="start">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Show in the bar</T>
                </MenuGroupLabel>
                {[...START_ITEMS, ...END_ITEMS].map((item) => (
                  <MenuCheckboxItem
                    key={item.id}
                    checked={shown(item)}
                    onCheckedChange={(checked) =>
                      setHidden((current) =>
                        checked ? current.filter((id) => id !== item.id) : [...current, item.id],
                      )
                    }
                  >
                    {m(item.label)}
                  </MenuCheckboxItem>
                ))}
              </MenuGroup>
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                <T>Empty items stay hidden.</T>
              </p>
            </MenuPopup>
          </Menu>
          <div className="flex-1" />
          {END_ITEMS.filter(shown).map(({ id, label, Item }) => (
            <Item key={id} {...props} label={m(label)} />
          ))}
        </div>
      </ScrollArea>
    </footer>
  );
}

type ItemProps = ThreadBarProps & { readonly label: string };

function BarItem({
  threadRef,
  label,
  details,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly label: string;
  readonly details: ReactNode;
  readonly children: ReactNode;
}) {
  const panelRevision = useRightPanelStore(
    (state) => state.userActionRevisionByThreadKey[scopedThreadKey(threadRef)] ?? 0,
  );
  const [openedAtRevision, setOpenedAtRevision] = useState<number | null>(null);
  const open = openedAtRevision === panelRevision;
  return (
    <Popover open={open} onOpenChange={(next) => setOpenedAtRevision(next ? panelRevision : null)}>
      <SharedTooltipTrigger
        label={label}
        disabled={open}
        render={<PopoverTrigger render={<Button size="micro" variant="ghost-muted" />} />}
      >
        <span className="sr-only">{label}</span>
        {children}
      </SharedTooltipTrigger>
      <PopoverPopup side="top" align="start" width="md" padding="none" aria-label={label}>
        {details}
      </PopoverPopup>
    </Popover>
  );
}

function MachineItem({ label, threadRef, blocks }: ItemProps) {
  const environment = useEnvironment(threadRef.environmentId);
  if (environment === null) return null;
  const { phase } = environment.connection;
  return (
    <BarItem
      threadRef={threadRef}
      label={label}
      details={<div className="p-2">{blocks.environment}</div>}
    >
      <EnvironmentMachineIcon
        kind={resolveEnvironmentMachineKind(environment.serverConfig)}
        aria-hidden
      />
      <span className="max-w-48 truncate @max-4xl:hidden">{environment.label}</span>
      <ConnectionStatusDot
        dotClassName={connectionPhaseDotClassName(phase)}
        pingClassName={connectionPhasePingClassName(phase)}
      />
    </BarItem>
  );
}

function useGitStatus({ threadRef: { environmentId }, gitCwd }: ThreadBarProps) {
  return useEnvironmentQuery(
    gitCwd === null ? null : vcsEnvironment.status({ environmentId, input: { cwd: gitCwd } }),
  ).data;
}

function BranchItem(props: ItemProps) {
  const { label, threadRef, gitCwd, blocks } = props;
  const gt = useGT();
  const status = useGitStatus(props);
  useAtomMount(
    vcsStatusRevalidation(
      gitCwd === null ? null : { environmentId: threadRef.environmentId, cwd: gitCwd },
    ),
  );
  if (!status?.isRepo) return null;
  const changes = resolveChangesTotals(status);
  return (
    <BarItem
      threadRef={threadRef}
      label={label}
      details={
        <div className="p-2">
          {blocks.branch}
          {blocks.git}
        </div>
      }
    >
      <GitBranchIcon aria-hidden />
      <span className="max-w-48 truncate @max-4xl:max-w-32">
        {status.refName ?? gt`Detached HEAD`}
      </span>
      {changes !== null && changes.insertions + changes.deletions > 0 ? (
        <DiffStatLabel
          additions={changes.insertions}
          deletions={changes.deletions}
          layout="inline"
        />
      ) : null}
    </BarItem>
  );
}

function PullRequestsItem(props: ItemProps) {
  const { label, threadRef, project, composerTarget } = props;
  const gitStatus = useGitStatus(props);
  const thread = useQuietThreadShell(threadRef);
  const branchPr = resolveDisplayedThreadPr({
    threadBranch: thread?.branch ?? null,
    gitStatus,
    pullRequests: thread?.pullRequests,
  });
  const { number, status } = useThreadDisplayedPullRequest(
    threadRef.environmentId,
    thread,
    branchPr,
    gitStatus?.sourceControlProvider,
  );
  if (number === undefined) return null;
  const others = (thread?.pullRequests?.length ?? 0) - 1;
  return (
    <BarItem
      threadRef={threadRef}
      label={label}
      details={
        <div className="p-2">
          <ThreadDetailsThreadPrRows
            threadRef={threadRef}
            project={project}
            branchPr={branchPr}
            branchSourceControlProvider={gitStatus?.sourceControlProvider}
            composerTarget={composerTarget}
          />
          <ThreadDetailsThreadIssueRows threadRef={threadRef} />
        </div>
      }
    >
      {status ? <status.Icon className={status.colorClass} aria-hidden /> : null}
      {`#${number}`}
      {others > 0 ? <span>{`+${others}`}</span> : null}
    </BarItem>
  );
}

function WorkingThreadsItem({ label, threadRef }: ItemProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const working = filterVisibleThreadListThreads(useQuietThreadShells(), {
    delegatedUnderParent: useDelegatedUnderParent(),
  }).filter(isThreadWorking);
  if (working.length === 0) return null;
  return (
    <BarItem
      threadRef={threadRef}
      label={label}
      details={
        <ThreadDetailsSection headingId="thread-bar-working-heading" title={label}>
          <div>
            {working.map((thread) => (
              <PopoverClose
                key={`${thread.environmentId}:${thread.id}`}
                render={<ThreadDetailsControl multiline />}
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
                  })
                }
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{thread.title}</span>
                  <span className="truncate text-xs font-normal text-muted-foreground">
                    {[
                      projects.find(
                        (project) =>
                          project.environmentId === thread.environmentId &&
                          project.id === thread.projectId,
                      )?.title,
                      environments.find(
                        (environment) => environment.environmentId === thread.environmentId,
                      )?.label,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </PopoverClose>
            ))}
          </div>
        </ThreadDetailsSection>
      }
    >
      <LoaderIcon aria-hidden />
      {gt({
        context: "number of threads whose agent is working",
      })`${{ count: working.length }} working`}
    </BarItem>
  );
}

function ServersItem({ label, threadRef, blocks }: ItemProps) {
  const gt = useGT();
  const servers = useThreadDiscoveredPorts(threadRef);
  const [first] = servers;
  if (first === undefined) return null;
  return (
    <BarItem threadRef={threadRef} label={label} details={blocks.servers}>
      <ServerIcon aria-hidden />
      {servers.length === 1 ? `:${first.port}` : gt`${{ count: servers.length }} servers`}
    </BarItem>
  );
}

function UsageItem({ label, threadRef, gitCwd, usage, blocks }: ItemProps) {
  const gt = useGT();
  const limit = useTightestLimit({
    ...usage,
    environmentId: threadRef.environmentId,
    cwd: gitCwd,
  });
  if (limit === null) return null;
  return (
    <BarItem threadRef={threadRef} label={label} details={blocks.usage}>
      <GaugeIcon aria-hidden />
      {limit.window.label}
      <span className={limitValueColor(limit.tone)}>
        {limit.showUsed
          ? gt({ context: "share of a usage limit" })`${{ percent: limit.displayed }}% used`
          : gt({ context: "share of a usage limit" })`${{ percent: limit.displayed }}% left`}
      </span>
    </BarItem>
  );
}

function ContextItem({ label, threadRef, usage: { contextWindow }, blocks }: ItemProps) {
  const gt = useGT();
  const locale = useFormattingLocale();
  if (contextWindow === null) return null;
  const used = contextWindowPercent(contextWindow);
  return (
    <BarItem threadRef={threadRef} label={label} details={blocks.context}>
      {gt({ context: "context window row label" })`Context`}
      <span className={limitValueColor(contextWindowTone(used))}>
        {used === null ? formatContextWindowTokens(contextWindow.usedTokens, locale) : `${used}%`}
      </span>
    </BarItem>
  );
}

function LoadItem({ label, threadRef, blocks }: ItemProps) {
  const gt = useGT();
  const load = useThreadBarMachineLoad(threadRef.environmentId);
  if (load === null) return null;
  const { snapshot, usedMemory, storage } = load;
  const readings = [
    {
      name: gt({ context: "machine load row label" })`CPU`,
      percent: snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization),
      tone: load.cpuTone,
    },
    {
      name: gt({ context: "machine load row label" })`Memory`,
      percent:
        snapshot.totalMemoryBytes > 0 ? percentOf(usedMemory / snapshot.totalMemoryBytes) : null,
      tone: load.memoryTone,
    },
    {
      name: gt({ context: "machine load row label" })`Disk`,
      percent: storage?.primary.usedPercent ?? null,
      tone: load.diskTone,
    },
  ].filter((reading) => reading.percent !== null);
  if (readings.length === 0) return null;
  return (
    <BarItem threadRef={threadRef} label={label} details={blocks.machineLoad}>
      <CpuIcon aria-hidden />
      {readings.map(({ name, percent, tone }) => (
        <span key={name} className="flex gap-1 tabular-nums">
          <span className="@max-6xl:sr-only">{name}</span>
          <span className={cn("min-w-[3ch] text-end", limitValueColor(tone))}>{`${percent}%`}</span>
        </span>
      ))}
    </BarItem>
  );
}

function AgentsItem({ label, threadRef, hasAgents, blocks }: ItemProps) {
  const gt = useGT();
  const running = useQuietThreadShell(threadRef)?.runningSubagentCount ?? 0;
  if (!hasAgents || blocks.relationships === null) return null;
  return (
    <BarItem threadRef={threadRef} label={label} details={blocks.relationships}>
      <BotIcon aria-hidden />
      {running > 0
        ? gt`${plural(
            { count: running },
            {
              one: part`${{ count: running }} agent running`,
              other: part`${{ count: running }} agents running`,
            },
          )}`
        : label}
    </BarItem>
  );
}

function HeavyQueueItem({ label, threadRef }: ItemProps) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const jobs = useHeavyJobs(threadRef.environmentId, { polling: useThreadBarPolling(), now });
  if (jobs.length === 0) return null;
  const running = jobs.filter((job) => job.state === "running").length;
  const waiting = jobs.length - running;
  return (
    <BarItem
      threadRef={threadRef}
      label={label}
      details={
        <ThreadDetailsSection headingId="thread-bar-heavy-heading" title={label}>
          <ul className="flex flex-col gap-2 px-2.5 text-xs">
            {jobs.map((job) => {
              const duration = formatDuration(Math.max(1, now - job.since * 1000), m);
              return (
                <li key={job.pid} className="min-w-0">
                  <div className="flex gap-2">
                    <span className="flex-1 truncate">{job.folder}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {job.state === "running"
                        ? gt`Running for ${{ duration }}`
                        : gt`Waiting for ${{ duration }}`}
                    </span>
                  </div>
                  <SharedTooltipTrigger
                    label={job.command}
                    variant="code"
                    render={<div className="truncate font-mono text-muted-foreground" />}
                  >
                    {job.command}
                  </SharedTooltipTrigger>
                </li>
              );
            })}
          </ul>
        </ThreadDetailsSection>
      }
    >
      <HammerIcon aria-hidden />
      {running > 0 ? gt({ context: "number of heavy jobs" })`${{ count: running }} running` : null}
      {waiting > 0 ? (
        <span className="text-warning-foreground">
          {gt({ context: "number of heavy jobs" })`${{ count: waiting }} waiting`}
        </span>
      ) : null}
    </BarItem>
  );
}
