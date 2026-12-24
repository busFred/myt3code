import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

/** Skill folders and instruction files of an environment; needs its `agentFiles` capability. */
export const agentFilesEnvironment = {
  skills: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:agent-files:skills",
    tag: WS_METHODS.agentFilesSkills,
    staleTimeMs: 0,
  }),
  instructions: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:agent-files:instructions",
    tag: WS_METHODS.agentFilesInstructions,
    staleTimeMs: 0,
  }),
  addedInstructions: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:added-instructions",
    tag: WS_METHODS.agentFilesAddedInstructions,
  }),
  read: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:read",
    tag: WS_METHODS.agentFilesRead,
  }),
  write: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:write",
    tag: WS_METHODS.agentFilesWrite,
  }),
  createSkill: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:create-skill",
    tag: WS_METHODS.agentFilesCreateSkill,
  }),
  importSkill: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:import-skill",
    tag: WS_METHODS.agentFilesImportSkill,
  }),
  remove: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:remove",
    tag: WS_METHODS.agentFilesRemove,
  }),
  linkRepository: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:link-repository",
    tag: WS_METHODS.agentFilesLinkRepository,
  }),
  unlinkRepository: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-files:unlink-repository",
    tag: WS_METHODS.agentFilesUnlinkRepository,
  }),
};
