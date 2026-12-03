/** Token-AND substring match for model picker filters. Empty or whitespace-only queries match all. */
export function modelMatches(model: string, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  const normalizedModel = model.toLowerCase();
  return normalizedQuery.split(/\s+/).every((token) => normalizedModel.includes(token));
}

export type ProviderAlive = {
  providers: readonly { id: string }[];
  custom: readonly { id: string }[];
  models: readonly { provider: string; id: string }[];
};

/** Is a favorited `provider/model` still offered by a provider this machine knows? A removed endpoint or a renamed
 * provider id leaves its favorites behind in the store; a provider merely signed out still counts as present, so its
 * stars survive a sign-out and return with it. `null` catalog (it did not answer) keeps the favorite. */
export function favoriteAlive(favorite: string, catalog: ProviderAlive | null, hostedProvider = "alinery"): boolean {
  const slash = favorite.indexOf("/");
  // A favorite without a `provider/` prefix cannot be attributed to a provider; keep it.
  if (slash <= 0) return true;
  const provider = favorite.slice(0, slash);
  if (provider === hostedProvider) return true;
  if (!catalog) return true;
  return (
    catalog.custom.some((row) => row.id === provider) ||
    catalog.providers.some((row) => row.id === provider) ||
    catalog.models.some((model) => `${model.provider}/${model.id}` === favorite)
  );
}

/** The catalog fields that say why a starred model cannot run here: which providers this daemon
 *  runs and how they are authenticated, and which exact `provider/model` pairs it offers. */
export type ProviderStatus = {
  providers: readonly { id: string; authenticated: boolean }[];
  custom: readonly { id: string }[];
  models: readonly { provider: string; id: string }[];
};

/** Why a starred `provider/model` cannot run here, or null when it can — or when the catalog did not
 *  answer, which never blocks a pick. "signed-out" only when this daemon cannot run the provider at
 *  all; a provider it does run but that does not offer this model id is "not-offered", which is not
 *  a sign-in problem and must not say so. */
export function favoriteElsewhere(favorite: string, catalog: ProviderStatus | null): "signed-out" | "not-offered" | null {
  if (!catalog) return null;
  const slash = favorite.indexOf("/");
  const provider = slash > 0 ? favorite.slice(0, slash) : "";
  if (catalog.models.some((model) => `${model.provider}/${model.id}` === favorite)) return null;
  const runsProvider =
    catalog.custom.some((row) => row.id === provider) ||
    catalog.providers.some((row) => row.id === provider && row.authenticated) ||
    catalog.models.some((model) => model.provider === provider);
  return runsProvider ? "not-offered" : "signed-out";
}

export type ModelRow = {
  model: string;
  favorite: boolean;
};

export function deriveModelRows(discovered: readonly string[], favorites: readonly string[], query: string): ModelRow[] {
  const favoriteModels = new Set(favorites);
  const favoriteRows: ModelRow[] = [];
  const otherRows: ModelRow[] = [];

  for (const model of discovered) {
    if (!modelMatches(model, query)) continue;
    const favorite = favoriteModels.has(model);
    (favorite ? favoriteRows : otherRows).push({ model, favorite });
  }

  return favoriteRows.concat(otherRows);
}
