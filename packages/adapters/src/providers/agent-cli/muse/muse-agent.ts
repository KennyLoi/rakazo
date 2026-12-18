import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { AcpAgentDescriptor } from "../../../runtime/acp/acp-agent.js";
import { MUSE_CLI_PROVIDER_ID } from "./provider-id.js";

/** The command Settings copies after a failed probe. The CLI reads its own browser cookies. */
export const MUSE_SIGN_IN_COMMAND = "muse-cli auth export";

/**
 * Muse answers as its own remote agent. Rakazo starts `muse-cli acp` and never reads
 * `cookies.txt` or `tokens.json`. The CLI does not run Rakazo's tools: a turn that reports one
 * of Muse's own tools is stopped.
 */
export const museAgent: AcpAgentDescriptor = {
  id: MUSE_CLI_PROVIDER_ID,
  label: "Muse",
  command: "muse-cli",
  acceptsImages: false,
  notInstalled:
    "Muse CLI is not installed on this server. Install it for the user that runs the Rakazo worker (`uv tool install muse-cli` or `pipx install muse-cli`).",
  signIn: `Run \`${MUSE_SIGN_IN_COMMAND}\` after signing in at https://muse.ai in your browser.`,
  async launch({ env }) {
    const localBin = join(homedir(), ".local", "bin");
    const pathKey =
      process.platform === "win32" && !("PATH" in env) && "Path" in env ? "Path" : "PATH";
    const currentPath = env[pathKey] ?? "";
    const parts = currentPath.split(delimiter).filter(Boolean);
    const nextEnv = parts.includes(localBin)
      ? env
      : { ...env, [pathKey]: [localBin, ...parts].join(delimiter) };
    return {
      args: ["acp"],
      env: { ...nextEnv, MUSE_NO_UPDATE_CHECK: "1" },
    };
  },
  toolCallName: (toolServer, tool) => `${toolServer}_${tool}`,
  reportedToolName: (update) =>
    typeof update.name === "string"
      ? update.name
      : update.sessionUpdate === "tool_call" && typeof update.title === "string"
        ? update.title
        : undefined,
};
