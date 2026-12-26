import { sortModelsForProviderInstance } from "@t3tools/client-runtime/model-ordering";
import { mergeModelOrder } from "@t3tools/client-runtime/state/shared-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import type { ModelPreferences } from "@t3tools/contracts/settings";
import { modelFavoriteChanges, resolveModelFavoriteSlug } from "@t3tools/shared/serverSettings";

type ListedModel = Pick<ServerProviderModel, "slug" | "name" | "isCustom" | "aliases">;

/** One account's model picker: which models are out, which are starred, and their order. */
export interface ModelList {
  readonly hidden: ReadonlyArray<string>;
  readonly order: ReadonlyArray<string>;
  readonly starred: ReadonlyArray<string>;
}

export interface ModelListMachine<M extends ListedModel = ServerProviderModel> {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** What the account can use on this machine. */
  readonly models: ReadonlyArray<M>;
  readonly list: ModelList;
}

export function readModelList(
  preferences: ModelPreferences,
  instanceId: ProviderInstanceId,
  models: ReadonlyArray<ServerProviderModel>,
): ModelList {
  const saved = preferences.providerModelPreferences[instanceId];
  const catalog = [{ instanceId, models }];
  return {
    hidden: saved?.hiddenModels ?? [],
    order: saved?.modelOrder ?? [],
    starred: [
      ...new Set(
        preferences.favorites
          .filter((favorite) => favorite.provider === instanceId)
          .map((favorite) => resolveModelFavoriteSlug(catalog, favorite)),
      ),
    ],
  };
}

/** The picker always shows models added by name, so taking one out means deleting it. */
const isOut = (list: ModelList, model: ListedModel) =>
  !model.isCustom && list.hidden.includes(model.slug);

export function modelsInPicker<M extends ListedModel>(list: ModelList, models: ReadonlyArray<M>) {
  return sortModelsForProviderInstance(
    models.filter((model) => !isOut(list, model)),
    { modelOrder: list.order, favoriteModels: list.starred, groupFavorites: true },
  );
}

export function modelsOutOfPicker<M extends ListedModel>(
  list: ModelList,
  models: ReadonlyArray<M>,
) {
  return models.filter((model) => isOut(list, model));
}

const without = (slugs: ReadonlyArray<string>, slug: string) =>
  slugs.filter((candidate) => candidate !== slug);

export function starModel(list: ModelList, slug: string, starred: boolean): ModelList {
  const others = without(list.starred, slug);
  return { ...list, starred: starred ? [...others, slug] : others };
}

export function takeModelOut(list: ModelList, slug: string): ModelList {
  return {
    ...list,
    hidden: [...without(list.hidden, slug), slug],
    starred: without(list.starred, slug),
  };
}

/** Puts the model at the end of the picker. */
export function putModelIn(
  list: ModelList,
  slug: string,
  models: ReadonlyArray<ListedModel>,
): ModelList {
  const shown = modelsInPicker(list, models).map((model) => model.slug);
  return {
    ...list,
    hidden: without(list.hidden, slug),
    order: [...without(mergeModelOrder(list.order, shown), slug), slug],
  };
}

/** Keeps stars and order, so that adding them again brings back the same picker. */
export const takeAllModelsOut = (
  list: ModelList,
  models: ReadonlyArray<ListedModel>,
): ModelList => ({
  ...list,
  hidden: [
    ...new Set([
      ...list.hidden,
      ...models.flatMap((model) => (model.isCustom ? [] : [model.slug])),
    ]),
  ],
});

/** Puts these models back where they were. */
export const putModelsBack = (list: ModelList, slugs: ReadonlyArray<string>): ModelList => ({
  ...list,
  hidden: list.hidden.filter((slug) => !slugs.includes(slug)),
});

/** Drops `slug` on the place `over` has now. */
export function moveModel(
  list: ModelList,
  slug: string,
  over: string,
  models: ReadonlyArray<ListedModel>,
): ModelList {
  const shown = modelsInPicker(list, models).map((model) => model.slug);
  const from = shown.indexOf(slug);
  const to = shown.indexOf(over);
  if (from < 0 || to < 0 || from === to) return list;
  const moved = shown.toSpliced(from, 1).toSpliced(to, 0, slug);
  return { ...list, order: mergeModelOrder(list.order, moved) };
}

/** Every model the account has on at least one machine. */
export function modelsOnAnyMachine<M extends ListedModel>(
  machines: ReadonlyArray<ModelListMachine<M>>,
): ReadonlyArray<M> {
  const bySlug = new Map<string, M>();
  for (const { models } of machines) {
    for (const model of models) {
      if (!bySlug.has(model.slug)) bySlug.set(model.slug, model);
    }
  }
  return [...bySlug.values()];
}

/** The machines that have a model, or null when every one of them does. */
export function machinesWithModel(
  machines: ReadonlyArray<ModelListMachine<ListedModel>>,
  slug: string,
): ReadonlyArray<string> | null {
  const having = machines.filter(({ models }) => models.some((model) => model.slug === slug));
  return having.length === machines.length ? null : having.map(({ label }) => label);
}

/** Two machines agree when the models both have look the same in both pickers. */
export function sameList(
  left: ModelListMachine<ListedModel>,
  right: ModelListMachine<ListedModel>,
): boolean {
  const view = (
    machine: ModelListMachine<ListedModel>,
    other: ModelListMachine<ListedModel>,
  ): string =>
    JSON.stringify(
      modelsInPicker(machine.list, machine.models)
        .filter((model) => other.models.some((candidate) => candidate.slug === model.slug))
        .map((model) => [model.slug, machine.list.starred.includes(model.slug)]),
    );
  return view(left, right) === view(right, left);
}

/** Adds what `other` says about models `list` has not heard of. */
function withUnknownModels(
  list: ModelList,
  known: ReadonlySet<string>,
  other: ModelListMachine<ListedModel>,
): ModelList {
  const unknown = new Set(
    other.models.map((model) => model.slug).filter((slug) => !known.has(slug)),
  );
  if (unknown.size === 0) return list;
  const add = (slugs: ReadonlyArray<string>, more: ReadonlyArray<string>) => [
    ...new Set([...slugs, ...more.filter((slug) => unknown.has(slug))]),
  ];
  return {
    hidden: add(list.hidden, other.list.hidden),
    starred: add(list.starred, other.list.starred),
    order:
      list.order.length === 0 ? other.list.order : mergeModelOrder(other.list.order, list.order),
  };
}

export interface ResolvedModelLists {
  readonly everywhere: ModelList;
  /** The machines with a list of their own. */
  readonly own: ReadonlySet<EnvironmentId>;
}

/**
 * Each machine only saves its own picker, so "everywhere" is the list most machines share, and
 * the ones that differ from it have their own. The machine this app runs on wins a tie.
 */
export function resolveModelLists(
  machines: ReadonlyArray<ModelListMachine<ListedModel>>,
  primaryEnvironmentId: EnvironmentId | null,
): ResolvedModelLists {
  const ranked = machines
    .map((machine) => ({
      machine,
      agreeing: machines.filter((other) => sameList(machine, other)),
    }))
    .toSorted(
      (left, right) =>
        right.agreeing.length - left.agreeing.length ||
        Number(right.machine.environmentId === primaryEnvironmentId) -
          Number(left.machine.environmentId === primaryEnvironmentId),
    );
  const shared = ranked[0];
  if (shared === undefined) {
    return { everywhere: { hidden: [], order: [], starred: [] }, own: new Set() };
  }
  const known = new Set(shared.machine.models.map((model) => model.slug));
  let everywhere = shared.machine.list;
  for (const machine of shared.agreeing) {
    everywhere = withUnknownModels(everywhere, known, machine);
    for (const model of machine.models) known.add(model.slug);
  }
  const agreeing = new Set(shared.agreeing.map((machine) => machine.environmentId));
  return {
    everywhere,
    own: new Set(
      machines.map((machine) => machine.environmentId).filter((id) => !agreeing.has(id)),
    ),
  };
}

/**
 * The change that turns `current`, as saved or on its way there, into `next`; null when they are
 * the same. `preferences` only says under which names a star was saved.
 */
export function modelListPatch(
  instanceId: ProviderInstanceId,
  models: ReadonlyArray<ServerProviderModel>,
  preferences: ModelPreferences,
  current: ModelList,
  next: ModelList,
): ServerSettingsPatch | null {
  const starChanges = (slugs: ReadonlyArray<string>, favorite: boolean) =>
    slugs.flatMap((model) =>
      modelFavoriteChanges(
        [{ instanceId, models }],
        preferences.favorites,
        { provider: instanceId, model },
        favorite,
      ),
    );
  const favorites = [
    ...starChanges(
      current.starred.filter((slug) => !next.starred.includes(slug)),
      false,
    ),
    ...starChanges(
      next.starred.filter((slug) => !current.starred.includes(slug)),
      true,
    ),
  ];
  const hiddenChange = (slugs: ReadonlyArray<string>, hidden: boolean) =>
    slugs.map((model) => ({ provider: instanceId, model, hidden }));
  const hidden = [
    ...hiddenChange(
      current.hidden.filter((slug) => !next.hidden.includes(slug)),
      false,
    ),
    ...hiddenChange(
      next.hidden.filter((slug) => !current.hidden.includes(slug)),
      true,
    ),
  ];
  const orderChanged = JSON.stringify(current.order) !== JSON.stringify(next.order);
  if (favorites.length === 0 && hidden.length === 0 && !orderChanged) return null;
  return {
    ...(favorites.length > 0 ? { setModelFavorites: favorites } : {}),
    ...(hidden.length > 0 ? { setModelsHidden: hidden } : {}),
    ...(orderChanged
      ? { setProviderModelOrder: { provider: instanceId, modelOrder: next.order } }
      : {}),
  };
}
