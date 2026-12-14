import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../connection/runtime";
import { useFilesystemReadAccess } from "./filesystem";
import { useEnvironmentQuery } from "./query";

const HeavyQueue = Schema.Struct({
  updatedAt: Schema.Number,
  jobs: Schema.Array(
    Schema.Struct({
      pid: Schema.Number,
      lane: Schema.Literals(["heavy", "light"]),
      state: Schema.Literals(["waiting", "running"]),
      since: Schema.Number,
      command: Schema.String,
      folder: Schema.String,
    }),
  ),
});
const decodeHeavyQueue = Schema.decodeUnknownOption(Schema.fromJsonString(HeavyQueue));

type HeavyJob = (typeof HeavyQueue.Type)["jobs"][number];

const heavyQueueFile = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:heavy-queue",
  tag: WS_METHODS.projectsReadFile,
  staleTimeMs: 15_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 0,
});

const ABANDONED_AFTER_MS = 60_000;

/** Jobs `~/.agents/bin/heavy` is running or holding back on the environment's machine. */
export function useHeavyJobs(
  environmentId: EnvironmentId,
  { polling, now }: { readonly polling: boolean; readonly now: number },
): ReadonlyArray<HeavyJob> {
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const file = useEnvironmentQuery(
    polling && canReadFiles
      ? heavyQueueFile({
          environmentId,
          input: { cwd: "/", relativePath: "/tmp/agent-heavy/queue.json", allowMissing: true },
        })
      : null,
  );
  const queue = Option.getOrNull(decodeHeavyQueue(file.data?.contents));
  if (queue === null || now - queue.updatedAt * 1000 > ABANDONED_AFTER_MS) return [];
  return queue.jobs.toSorted((a, b) => a.state.localeCompare(b.state) || a.since - b.since);
}
