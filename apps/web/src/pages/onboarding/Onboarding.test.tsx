// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { NavigateFunction } from "react-router-dom";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let account = deferred<unknown>();
const billing = vi.hoisted(() => ({
  status: { canManage: true, creditPurchasesEnabled: true, balanceUsd: 0 },
}));

vi.mock("../../components/billing/SubscriptionGate", () => ({ useBilling: () => billing }));

vi.mock("../../lib/query/rpc", () => {
  const rpc = {
    onboarding: { firstBot: vi.fn() },
    billing: {
      selectFunding: vi.fn(async () => ({ ok: true })),
      purchaseCredits: vi.fn(async () => ({ url: "https://checkout.example.test/" })),
      status: vi.fn(),
    },
    me: vi.fn(() => {
      account = deferred();
      return account.promise;
    }),
    models: {
      connect: vi.fn(),
      list: vi.fn(async () => [
        {
          provider: "openai-compatible",
          providerName: "OpenAI-compatible",
          id: "",
          label: "Custom",
          billing: "API key",
        },
      ]),
      probeCli: vi.fn(),
      probeOpenAiCompatible: vi.fn(async () => ({
        models: Array.from({ length: 11 }, (_, index) => `found-${index}`),
      })),
    },
  };
  return { selectedSpaceId: () => null, rpc, createSpaceRpc: () => rpc, rpcForSpace: () => rpc };
});

import { rpc } from "../../lib/query/rpc";
import { OnboardingPage } from "./Onboarding";

const roots = new Set<Root>();

function mountRoot(host = document.body.appendChild(document.createElement("div"))) {
  const root = createRoot(host);
  roots.add(root);
  const client = new QueryClient();
  return {
    render: (node: ReactNode) =>
      root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>),
  };
}

async function cleanup() {
  await act(async () => {
    for (const root of roots) root.unmount();
    roots.clear();
    // Session stores defer their cleanup after the last subscriber leaves. Run it
    // while jsdom still owns window, before restoring real timers and globals.
    await vi.runOnlyPendingTimersAsync();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null)),
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
});
afterEach(async () => {
  try {
    await cleanup();
  } finally {
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it("marks onboarding as usable for the desktop only once a step shows", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = mountRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  const marked = () => host.querySelector('[data-rakazo-surface="onboarding"]');
  expect(marked()).toBeNull();

  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  );
  expect(host.querySelector("h1")?.textContent).toBe("Connect a model");
  expect(marked()).not.toBeNull();
});

it("recovers a failed discovery and searches a long custom endpoint list during onboarding", async () => {
  const probe = vi.mocked(rpc.models.probeOpenAiCompatible);
  probe.mockClear();
  probe.mockRejectedValueOnce(new Error("Temporary discovery failure"));
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  );
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === "More providers")!
      .click(),
  );
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Provider"]')!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === "OpenAI-compatible")!
      .click(),
  );
  const change = async (label: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await change("OpenAI-compatible server URL", "https://models.example.test/v1");
  await act(async () =>
    vi.waitFor(() => expect(rpc.models.probeOpenAiCompatible).toHaveBeenCalled()),
  );
  expect(document.body.textContent).toContain("Temporary discovery failure");
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === "Try again")!
      .click(),
  );
  expect(probe).toHaveBeenCalledTimes(2);
  expect(probe).toHaveBeenLastCalledWith(
    expect.objectContaining({
      baseUrl: "https://models.example.test/v1",
      apiProtocol: "chat-completions",
    }),
  );
  // Nothing is chosen until the user picks a model.
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="Choose a model"]')!.click(),
  );
  await change("Search models", "found-10");
  expect([...document.querySelectorAll("[cmdk-item]")].map((row) => row.textContent)).toEqual([
    "found-10",
    "Other model…",
  ]);
  await act(async () => document.querySelector<HTMLElement>("[cmdk-item]")!.click());
  expect(document.querySelector('[aria-label="Models from server"]')?.textContent).toBe("found-10");
});

function cliCatalogEntry(provider: string, providerName: string, signInCommand: string) {
  return {
    provider,
    providerName,
    id: provider,
    label: providerName,
    auth: "cli",
    placeholder: true,
    cliSetup: { signInCommand },
  };
}

const POPULAR_ONBOARDING_CATALOG = [
  { provider: "openai-codex", providerName: "ChatGPT", id: "gpt", label: "GPT" },
  {
    provider: "anthropic",
    providerName: "Anthropic",
    id: "claude",
    label: "Claude",
    auth: "oauth",
  },
  { provider: "openai", providerName: "OpenAI", id: "gpt-test", label: "GPT test" },
  { provider: "openrouter", providerName: "OpenRouter", id: "router", label: "Router" },
  { provider: "google", providerName: "Google", id: "gemini", label: "Gemini" },
  {
    provider: "openai-compatible",
    providerName: "OpenAI-compatible",
    id: "",
    label: "Custom",
  },
  cliCatalogEntry(
    "antigravity-cli",
    "Gemini (Antigravity CLI)",
    'agy acp --gemini-dir "$HOME/.rakazo-antigravity" --login',
  ),
  cliCatalogEntry("muse-cli", "Muse CLI", "muse-cli auth export"),
];

async function renderModelStep() {
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  );
}

function buttonByText(text: string) {
  return [...document.querySelectorAll("button")].find((button) => button.textContent === text);
}

it("keeps the six popular provider buttons and lists personal CLIs under More providers", async () => {
  vi.mocked(rpc.models.list).mockResolvedValueOnce(POPULAR_ONBOARDING_CATALOG as never);
  vi.mocked(rpc.models.probeCli).mockResolvedValue({ models: [], defaultModelId: undefined });
  await renderModelStep();

  const popular = [...document.querySelectorAll(".grid button")].map(
    (button) => button.textContent,
  );
  expect(popular).toEqual([
    "ChatGPT",
    "Anthropic",
    "OpenAI API",
    "Anthropic API",
    "OpenRouter",
    "Google",
  ]);
  expect(popular).not.toContain("Muse CLI");
  expect(popular).not.toContain("Gemini (Antigravity CLI)");

  await act(async () => buttonByText("More providers")!.click());
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Provider"]')!.click());
  const options = [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.textContent,
  );
  expect(options).toContain("Muse CLI");
  expect(options).toContain("Gemini (Antigravity CLI)");
  expect(options).not.toContain("muse-cli");
  expect(options).not.toContain("antigravity-cli");

  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === "Gemini (Antigravity CLI)")!
      .click(),
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(rpc.models.probeCli).toHaveBeenCalledWith(
        { provider: "antigravity-cli" },
        { signal: expect.any(AbortSignal) },
      ),
    ),
  );
  expect(document.querySelector('input[type="password"]')).toBeNull();
});

it("verifies a personal CLI after a probe error and continues without an API key", async () => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.mocked(rpc.models.list).mockResolvedValueOnce(POPULAR_ONBOARDING_CATALOG as never);
  const probe = vi.mocked(rpc.models.probeCli);
  probe.mockReset();
  probe.mockRejectedValueOnce(new Error("Muse is not signed in.")).mockResolvedValueOnce({
    models: [
      { id: "muse-default", label: "Muse" },
      { id: "muse-fast", label: "Muse Fast" },
    ],
    defaultModelId: "muse-default",
  });
  await renderModelStep();

  await act(async () => buttonByText("More providers")!.click());
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Provider"]')!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === "Muse CLI")!
      .click(),
  );
  await act(async () => vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1)));

  expect(document.body.textContent).toContain("Muse is not signed in.");
  expect(document.body.textContent).toContain(
    "Self-hosting setup: install the CLI on the computer running Rakazo, run this command to sign in, then select Verify.",
  );
  expect(document.body.textContent).toContain("muse-cli auth export");
  expect(document.querySelector('[aria-label="Copy command"]')).not.toBeNull();
  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(buttonByText("Continue")?.hasAttribute("disabled")).toBe(true);

  await act(async () => buttonByText("Verify")!.click());
  await act(async () => vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2)));
  expect(probe).toHaveBeenLastCalledWith(
    { provider: "muse-cli" },
    { signal: expect.any(AbortSignal) },
  );
  expect(document.body.textContent).toContain("Muse");
  expect(buttonByText("Refresh models")).toBeDefined();
  expect(document.body.textContent).not.toContain("Muse is not signed in.");

  await act(async () => buttonByText("Continue")!.click());
  expect(rpc.models.connect).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: "muse-cli",
      cli: true,
      modelId: "muse-default",
      enabledModelIds: ["muse-default", "muse-fast"],
      label: "Muse CLI",
      surface: "web",
    }),
  );
  expect(rpc.models.connect).not.toHaveBeenCalledWith(
    expect.objectContaining({ apiKey: expect.anything() }),
  );
});

it("connects a model once when Continue is clicked again while the first connect runs", async () => {
  vi.mocked(rpc.models.list).mockResolvedValueOnce([
    { provider: "openai", providerName: "OpenAI", id: "gpt-test", label: "GPT test" },
  ] as never);
  i18n.load("en", {});
  i18n.activate("en");
  const connect = deferred<unknown>();
  vi.mocked(rpc.models.connect).mockReturnValue(connect.promise as never);
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  );
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((each) => each.textContent === text)!;
  await act(async () => button("OpenAI API").click());
  const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(key, "sk-test");
    key.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Continue").click());
  await act(async () => button("Continue").click());
  expect(rpc.models.connect).toHaveBeenCalledOnce();
});

it("offers a retry when the model list fails to load", async () => {
  vi.mocked(rpc.models.list)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([
      { provider: "openai", providerName: "OpenAI", id: "gpt-test", label: "GPT test" },
    ] as never);
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  );
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((each) => each.textContent === text);
  await act(async () => button("Try again")!.click());
  expect(button("OpenAI API")).toBeDefined();
  expect(button("Try again")).toBeUndefined();
});

it.each([false, true])(
  "uses starter credits without checkout (classic picker %s)",
  async (classicModelPicker) => {
    vi.clearAllMocks();
    vi.mocked(rpc.onboarding.firstBot).mockReturnValueOnce(deferred<{ botId: string }>().promise);
    const root = mountRoot();
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/onboarding"]}>
          <Routes>
            <Route path="/onboarding/:step?" element={<OnboardingPage />} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    await act(async () =>
      account.resolve({
        needsModel: false,
        starterCredits: true,
        classicModelPicker,
        needsSignupSurvey: false,
        billingEnabled: true,
      }),
    );
    if (classicModelPicker) {
      await act(async () =>
        document.querySelector<HTMLElement>('[aria-label="Provider"]')!.click(),
      );
      await act(async () =>
        [...document.querySelectorAll<HTMLElement>('[role="option"]')]
          .find((option) => option.textContent === "Rakazo credits")!
          .click(),
      );
    }
    for (const label of classicModelPicker ? ["Continue"] : ["Rakazo credits", "Continue"])
      await act(async () =>
        [...document.querySelectorAll("button")]
          .find((button) => button.textContent === label)!
          .click(),
      );
    expect(rpc.onboarding.firstBot).toHaveBeenCalledOnce();
    expect(rpc.billing.selectFunding).not.toHaveBeenCalled();
    expect(rpc.billing.purchaseCredits).not.toHaveBeenCalled();
  },
);

it.each([
  [0, 0],
  [5, 5],
  [0, 5],
  [5, 0],
])("checks the balance again before checkout ($%i to $%i)", async (balance, current) => {
  vi.mocked(rpc.billing.status, { partial: true }).mockResolvedValueOnce({
    ...billing.status,
    balanceUsd: current,
    funding: current ? "credits" : "byok",
    access: true,
    hasCustomer: true,
    state: "trialing",
  });
  billing.status.balanceUsd = balance;
  vi.clearAllMocks();
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: true }),
  );
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === "Rakazo credits")!
      .click(),
  );
  expect(Boolean(document.querySelector('[aria-label="Monthly plan"]'))).toBe(!balance);
  expect(rpc.billing.purchaseCredits).not.toHaveBeenCalled();
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === (balance ? "Continue" : "Subscribe"))!
      .click(),
  );
  expect(rpc.billing.selectFunding).toHaveBeenCalledWith({ funding: "credits", surface: "web" });
  if (current) {
    expect(rpc.billing.purchaseCredits).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/onboarding");
  } else if (balance) {
    expect(rpc.billing.purchaseCredits).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Monthly plan"]')).not.toBeNull();
  } else {
    expect(rpc.billing.purchaseCredits).toHaveBeenCalledWith({
      monthly: true,
      amountCents: expect.any(Number),
    });
    expect(assign).toHaveBeenCalledWith("https://checkout.example.test/");
  }
});

it.each([
  [
    "arrives",
    () => account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  ],
  ["fails", () => account.reject(new Error("offline"))],
])("stays on the next page when the account read %s after leaving", async (_outcome, settle) => {
  const router = {} as { navigate: NavigateFunction; pathname: string };
  function Router() {
    router.navigate = useNavigate();
    router.pathname = useLocation().pathname;
    return null;
  }
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Router />
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
          <Route path="/sign-in" element={null} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () => router.navigate("/sign-in"));
  expect(router.pathname).toBe("/sign-in");

  await act(async () => settle());
  expect(router.pathname).toBe("/sign-in");
});

it.each([
  ["opens the first bot the server made", "chief-1", "/app/chief-1"],
  ["opens the Space as it is when the server made none", null, "/app"],
])("%s", async (_name, botId, path) => {
  vi.mocked(rpc.onboarding.firstBot).mockResolvedValue({ botId });
  const host = document.body.appendChild(document.createElement("div"));
  const root = mountRoot(host);
  let pathname = "";
  function Location() {
    pathname = useLocation().pathname;
    return null;
  }
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
          <Route path="/app/*" element={null} />
        </Routes>
        <Location />
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: false, needsSignupSurvey: false, billingEnabled: false }),
  );
  await vi.waitFor(() => expect(pathname).toBe(path));
  expect(rpc.onboarding.firstBot).toHaveBeenCalledOnce();
});

it("keeps the linked pricing plan when onboarding takes a user with access to their first bot", async () => {
  const firstBot = deferred<{ botId: string }>();
  vi.mocked(rpc.onboarding.firstBot).mockReturnValueOnce(firstBot.promise);
  const root = mountRoot();
  let destination = "";
  function Location() {
    const { pathname, search } = useLocation();
    destination = pathname + search;
    return null;
  }
  const search = "?plans=pro&interval=month";
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[`/onboarding${search}`]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
          <Route path="/app/*" element={null} />
        </Routes>
        <Location />
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: false, needsSignupSurvey: false, billingEnabled: true }),
  );
  expect(destination).toBe(`/onboarding${search}`);

  await act(async () => firstBot.resolve({ botId: "chief-1" }));
  expect(destination).toBe(`/app/chief-1${search}`);
});

it("cleans up the account session before the browser globals are torn down", async () => {
  const removeListener = vi.spyOn(window, "removeEventListener");
  const root = mountRoot();
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/onboarding"]}>
        <Routes>
          <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () =>
    account.resolve({ needsModel: true, needsSignupSurvey: false, billingEnabled: false }),
  );
  expect(document.querySelector('[aria-label="Account"]')).not.toBeNull();

  await cleanup();

  // Model environment teardown without relying on a race with the real clock.
  const browserWindow = window;
  vi.stubGlobal("window", undefined);
  Reflect.deleteProperty(globalThis, "window");
  try {
    await vi.runOnlyPendingTimersAsync();
  } finally {
    vi.stubGlobal("window", browserWindow);
  }
  expect(removeListener).toHaveBeenCalledWith("storage", expect.any(Function));
});
