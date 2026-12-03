import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveAzureBaseUrl } from "@earendil-works/pi-ai/api/azure-openai-config";
import { setBedrockProviderModule } from "@earendil-works/pi-ai/api/bedrock-converse-stream.lazy";
import { stream as bedrockStream, streamSimple as bedrockStreamSimple } from "@earendil-works/pi-ai/api/bedrock-converse-stream";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { CreateModelsOptions, MutableModels } from "@earendil-works/pi-ai/models";
import { writeOwnerOnly } from "./platform/fs.ts";
import { credentialPath, openCredentialStore } from "./credentials.ts";
import { checkCustom, type CustomModelTest, type CustomProblem, customProviderPath, openCustomProviders, type CustomProviderPublic, testCustom } from "./customProviders.ts";
import { createLoginBroker, type LoginStatus } from "./login.ts";
import { installAlineryProvider } from "./provider.ts";

// Pi loads these through a variable import so a bundler will not follow them.
// Inside the compiled daemon that import is `./xai.js` or `./bedrock-converse-stream.js`
// from the binary itself, and the file is not there. Register the static copies instead.
registerBunOAuthFlows();
setBedrockProviderModule({ stream: bedrockStream, streamSimple: bedrockStreamSimple });

export type LoginProviderRow = {
  id: string;
  name: string;
  authenticated: boolean;
  /** A credential file entry. Env and ambient files can authenticate without one, and those cannot be signed out here. */
  stored: boolean;
  apiKey: boolean;
  oauth: boolean;
  apiKeyName: string;
  oauthName: string;
};

export type ProviderCatalog = {
  providers: LoginProviderRow[];
  models: { provider: string; id: string }[];
  custom: CustomProviderPublic[];
};

type AuthContext = NonNullable<CreateModelsOptions["authContext"]>;

/** Pi reads provider keys through this, not `process.env`. Only the Grok key the app injected is visible. */
export function vinculumAuthContext(): AuthContext {
  return {
    async env(name) {
      if (name !== "XAI_API_KEY") return undefined;
      const value = process.env.XAI_API_KEY?.trim();
      return value || undefined;
    },
    async fileExists(path) {
      const expanded = path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
      try {
        return existsSync(expanded);
      } catch {
        return false;
      }
    },
  };
}

/**
 * Pi's Azure catalog has DeepSeek V4 Pro and no Grok. Foundry also serves
 * DeepSeek V4 Flash and Grok 4.7 on that same chat-completions path. The id
 * is the deployment name the request sends.
 */
function installAzureFoundryModels(models: MutableModels) {
  const azure = models.getProvider("azure");
  const pro = models.getModel("azure", "deepseek-v4-pro");
  if (!azure || !pro || pro.api !== "openai-completions") return;
  const grok = models.getModel("xai", "grok-4.7");
  const additions = [
    { ...structuredClone(pro), id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    {
      ...structuredClone(pro),
      id: "grok-4.7",
      name: "Grok 4.7",
      input: [...(grok?.input ?? ["text", "image"])],
      contextWindow: grok?.contextWindow ?? 500_000,
      maxTokens: grok?.maxTokens ?? 500_000,
      thinkingLevelMap: grok?.thinkingLevelMap ? { ...grok.thinkingLevelMap } : pro.thinkingLevelMap,
      cost: grok?.cost ? structuredClone(grok.cost) : pro.cost,
      inputLimits: grok?.inputLimits ? structuredClone(grok.inputLimits) : pro.inputLimits,
    },
  ].filter((model) => !azure.getModels().some((existing) => existing.id === model.id));
  if (additions.length === 0) return;
  const chat = azure.getModels.bind(azure);
  const all = azure.getAllModels?.bind(azure) ?? chat;
  azure.getModels = () => [...chat(), ...additions];
  azure.getAllModels = () => [...all(), ...additions];
}

/**
 * Pi's Azure login asks for the key and nothing else. The endpoint is provider
 * config, not the key, so it has to ride along on the credential or the next
 * request throws "base URL is required".
 */
function installAzureEndpointPrompt(models: MutableModels) {
  const apiKey = models.getProvider("azure")?.auth.apiKey;
  const login = apiKey?.login;
  if (!apiKey || !login) return;
  apiKey.login = async (interaction) => {
    const credential = await login(interaction);
    interaction.signal.throwIfAborted();
    const entered = (
      await interaction.prompt({
        type: "text",
        message: "Enter Azure OpenAI endpoint URL or resource name",
        placeholder: "https://example.openai.azure.com",
      })
    ).trim();
    interaction.signal.throwIfAborted();
    if (!entered) throw new Error("Azure OpenAI base URL is required");
    const env = { ...(credential.env ?? {}) };
    if (entered.includes("://") || entered.includes(".") || entered.includes("/")) {
      env.AZURE_OPENAI_BASE_URL = entered.includes("://") ? entered : `https://${entered}`;
    } else {
      env.AZURE_OPENAI_RESOURCE_NAME = entered;
    }
    resolveAzureBaseUrl({}, { env });
    return { ...credential, env };
  };
}

function deviceId(appConfig: string): string {
  const path = join(dirname(appConfig), "provider-device-id");
  try {
    const existing = readFileSync(path, "utf8").trim();
    if (existing) return existing;
  } catch {
    /* first login creates it */
  }
  const id = randomUUID();
  mkdirSync(dirname(path), { recursive: true });
  writeOwnerOnly(path, id);
  return id;
}

export function openProviderRuntime(appConfig: string) {
  const credentials = openCredentialStore(credentialPath(appConfig));
  const models = builtinModels({ credentials, authContext: vinculumAuthContext() });
  installAzureFoundryModels(models);
  installAzureEndpointPrompt(models);
  installAlineryProvider(models, appConfig);
  const custom = openCustomProviders(customProviderPath(appConfig));
  custom.register(models);
  const login = createLoginBroker(models, { agentName: "Alinery", getDeviceId: () => deviceId(appConfig) });

  /** Reconcile the machine-wide custom-provider file before this daemon serves provider state:
   *  another repository's daemon — or any writer — may have saved since this one started. */
  const refreshCustom = () => custom.refresh(models);
  const catalog = () => {
    refreshCustom();
    return providerCatalog(models, credentials, custom.publicList());
  };
  const builtIn = () => {
    refreshCustom();
    const own = new Set(custom.list().map((row) => row.id));
    return new Set(models.getProviders().map((provider) => provider.id).filter((id) => !own.has(id)));
  };

  return {
    models,
    catalog,
    refreshCustom,
    startLogin(provider: string, method: "api_key" | "oauth"): LoginStatus {
      return login.start(provider, method);
    },
    pollLogin(loginId: string): LoginStatus {
      return login.poll(loginId);
    },
    replyLogin(loginId: string, value: string) {
      login.reply(loginId, value);
    },
    cancelLogin(loginId: string) {
      login.cancel(loginId);
    },
    async logout(provider: string): Promise<ProviderCatalog> {
      await models.logout(provider);
      return catalog();
    },
    async saveCustom(config: string, replaces?: string): Promise<ProviderCatalog> {
      custom.save(config, builtIn(), models, replaces);
      return catalog();
    },
    /** The editor's check as the user types; with `live`, also one request per model when nothing is an error. */
    async checkCustom(config: string, live: boolean): Promise<{ problems: CustomProblem[]; tests: CustomModelTest[] }> {
      refreshCustom(); // SAVED_KEY and the taken-id set see the current file, not this daemon's startup snapshot
      const { providers, problems } = checkCustom(config, builtIn(), custom.list());
      const tests = live && !problems.some((problem) => problem.error) ? await testCustom(providers) : [];
      return { problems, tests };
    },
    async deleteCustom(id: string): Promise<ProviderCatalog> {
      custom.remove(id, models);
      return catalog();
    },
  };
}

export async function providerCatalog(
  models: MutableModels,
  credentials: NonNullable<CreateModelsOptions["credentials"]>,
  custom: CustomProviderPublic[],
): Promise<ProviderCatalog> {
  const stored = new Set((await credentials.list()).map((row) => row.providerId));
  const providers: LoginProviderRow[] = [];
  await Promise.all(
    models.getProviders().map(async (provider) => {
      if (provider.id === "alinery") return;
      const apiKey = Boolean(provider.auth.apiKey?.login);
      const oauth = Boolean(provider.auth.oauth?.login);
      if (!apiKey && !oauth) return;
      let authenticated = stored.has(provider.id);
      if (!authenticated) {
        try {
          authenticated = Boolean(await models.checkAuth(provider.id));
        } catch {
          authenticated = false;
        }
      }
      providers.push({
        id: provider.id,
        name: provider.name,
        authenticated,
        stored: stored.has(provider.id),
        apiKey,
        oauth,
        apiKeyName: provider.auth.apiKey?.name ?? "",
        oauthName: provider.auth.oauth?.name ?? "",
      });
    }),
  );
  providers.sort((a, b) => a.name.localeCompare(b.name));
  const available = await models.getAvailable();
  return {
    providers,
    models: available.map((model) => ({ provider: model.provider, id: model.id })),
    custom,
  };
}
