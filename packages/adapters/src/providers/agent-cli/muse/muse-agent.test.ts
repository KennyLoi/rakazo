import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostCredentialSource, resolveDeploymentModel } from "../../../models/deployment-model.js";
import { MUSE_SIGN_IN_COMMAND, museAgent } from "./muse-agent.js";
import { MUSE_CLI_PROVIDER_ID } from "./provider-id.js";

let operatorHome: string | undefined;

function useTestHome(): string {
  operatorHome = mkdtempSync(join(tmpdir(), "rakazo-muse-test-"));
  vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", operatorHome);
  return operatorHome;
}

afterEach(() => {
  vi.unstubAllEnvs();
  if (operatorHome) rmSync(operatorHome, { recursive: true, force: true });
  operatorHome = undefined;
});

describe("museAgent", () => {
  it("starts muse-cli acp without reading the Muse login files", async () => {
    const home = useTestHome();
    const configDir = join(home, ".config", "muse-cli");
    mkdirSync(configDir, { recursive: true });
    const cookieSecret = "hatch_sess=must-not-leak";
    writeFileSync(join(configDir, "cookies.txt"), cookieSecret);
    writeFileSync(join(configDir, "tokens.json"), '{"access_token":"must-not-leak"}');

    const launch = await museAgent.launch({
      files: home,
      instructions: "You are Pip.",
      toolServer: "rakazo",
      env: { PATH: "/usr/bin", HOME: home },
    });

    const localBin = join(home, ".local", "bin");
    expect(launch.args).toEqual(["acp"]);
    expect(launch.env).toEqual({
      PATH: `${localBin}${delimiter}/usr/bin`,
      HOME: home,
      MUSE_NO_UPDATE_CHECK: "1",
    });
    expect(JSON.stringify(launch)).not.toContain("must-not-leak");
    expect(JSON.stringify(launch)).not.toContain("cookies.txt");
    expect(JSON.stringify(launch)).not.toContain("tokens.json");
  });

  it("leaves PATH alone when ~/.local/bin is already on it", async () => {
    const home = useTestHome();
    const localBin = join(home, ".local", "bin");
    const path = `${localBin}${delimiter}/usr/bin`;

    const launch = await museAgent.launch({
      files: home,
      instructions: "",
      toolServer: "",
      env: { PATH: path, HOME: home },
    });

    expect(launch.env.PATH).toBe(path);
    expect(launch.env.MUSE_NO_UPDATE_CHECK).toBe("1");
  });

  it("names Rakazo tools and reports a call from name or title", () => {
    expect(museAgent.acceptsImages).toBe(false);
    expect(museAgent.command).toBe("muse-cli");
    expect(museAgent.signIn).toContain(MUSE_SIGN_IN_COMMAND);
    expect(museAgent.toolCallName("rakazo", "ask_user")).toBe("rakazo_ask_user");
    expect(museAgent.reportedToolName?.({ name: "rakazo_ask_user" })).toBe("rakazo_ask_user");
    expect(museAgent.reportedToolName?.({ sessionUpdate: "tool_call", title: "bash" })).toBe(
      "bash",
    );
    expect(museAgent.reportedToolName?.({ sessionUpdate: "tool_call_update" })).toBeUndefined();
  });

  it("is a deployment model the operator configures with the CLI's own sign-in", () => {
    const model = resolveDeploymentModel({
      PI_DEFAULT_PROVIDER: MUSE_CLI_PROVIDER_ID,
      PI_DEFAULT_CREDENTIALS: "host",
      PI_DEFAULT_MODEL: "muse-default",
    });

    expect(model).toMatchObject({ configured: true, hostCredentials: true, key: undefined });
    expect(hostCredentialSource(MUSE_CLI_PROVIDER_ID)).toBe("CLI");
  });
});
