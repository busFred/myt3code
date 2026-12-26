import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS as DndCSS } from "@dnd-kit/utilities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { T, useGT, useMessages, msg } from "gt-react";
import { GripVerticalIcon, PencilIcon, PlusIcon, StarIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";

import {
  machinesWithModel,
  type ModelList,
  type ModelListMachine,
  modelsInPicker,
  modelsOnAnyMachine,
  modelsOutOfPicker,
  moveModel,
  putModelIn,
  putModelsBack,
  starModel,
  takeAllModelsOut,
  takeModelOut,
} from "./modelLists";
import type { ModelListScope } from "./useModelLists";
import { SectionHeading } from "../ui/Section";

type ModelListEdit = (list: ModelList, models: ReadonlyArray<ServerProviderModel>) => ModelList;

const EVERYWHERE = "everywhere";

function joinNames(names: ReadonlyArray<string>, resolve: MessageResolver): string {
  const last = names.at(-1) ?? "";
  if (names.length < 2) return last;
  if (names.length < 4)
    return resolve(msg`${{ names: names.slice(0, -1).join(", ") }} and ${{ last }}`);
  return resolve(
    msg`${{ names: names.slice(0, 2).join(", ") }} and ${{ count: names.length - 2 }} more`,
  );
}

/** The models one account offers in the picker, for every machine or for one of them. */
export function ModelsInPicker({
  machines,
  everywhere,
  own,
  scope: requestedScope,
  onScopeChange,
  onSave,
  onUseEverywhereList,
  onEditCustomModel,
  onRemoveCustomModel,
}: {
  readonly machines: ReadonlyArray<ModelListMachine & { readonly connected: boolean }>;
  readonly everywhere: ModelList;
  readonly own: ReadonlySet<EnvironmentId>;
  readonly scope: ModelListScope;
  readonly onScopeChange: (scope: ModelListScope) => void;
  /** `edit` gets the list as it is by then, which a quick second click has already changed. */
  readonly onSave: (scope: ModelListScope, edit: ModelListEdit) => void;
  readonly onUseEverywhereList: (environmentId: EnvironmentId) => void;
  readonly onEditCustomModel: (scope: ModelListScope, slug: string) => void;
  readonly onRemoveCustomModel: (scope: ModelListScope, slug: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  // A machine that disconnects while its list is open has nothing left to show or change.
  const machine = machines.find(({ environmentId }) => environmentId === requestedScope);
  const scope = machine?.environmentId ?? null;
  const isOff = machine?.connected === false;
  const list = machine?.list ?? everywhere;
  const models = machine?.models ?? modelsOnAnyMachine(machines);
  const shown = modelsInPicker(list, models);
  const rest = modelsOutOfPicker(list, models);
  const wanted = query.trim().toLowerCase();
  const found = rest.filter((model) =>
    [model.name, model.slug].some((text) => text.toLowerCase().includes(wanted)),
  );
  const ownNames = machines.filter(({ environmentId }) => own.has(environmentId));

  const only = (slug: string) => {
    if (scope !== null) return undefined;
    const names = machinesWithModel(machines, slug);
    return names === null || names.length === 0
      ? undefined
      : gt`${{ machines: joinNames(names, m) }} only`;
  };
  const save = (edit: ModelListEdit) => onSave(scope, edit);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    save((now, all) => moveModel(now, String(active.id), String(over.id), all));
  };

  return (
    <div>
      <SectionHeading
        action={
          shown.some((model) => !model.isCustom) ? (
            <Button size="micro" variant="link" onClick={() => save(takeAllModelsOut)}>
              <T context="button, takes every model out of the picker">Remove all</T>
            </Button>
          ) : null
        }
      >
        <T>Models in the picker</T>
      </SectionHeading>
      {machines.length > 1 ? (
        <>
          <ToggleGroup
            aria-label={gt`Machine`}
            className="mt-2 mb-1 w-full flex-wrap"
            value={[scope ?? EVERYWHERE]}
            onValueChange={([next]) => {
              if (next === undefined) return;
              onScopeChange(next === EVERYWHERE ? null : (next as EnvironmentId));
            }}
          >
            <Toggle value={EVERYWHERE}>
              <T>Everywhere</T>
            </Toggle>
            {machines.map(({ environmentId, label, connected }) => (
              <Toggle key={environmentId} value={environmentId}>
                <span className={cn("px-1", !connected && "text-muted-foreground/60")}>
                  {label}
                  {connected ? null : (
                    <span className="sr-only">
                      {" "}
                      <T>(off)</T>
                    </span>
                  )}
                  {own.has(environmentId) ? (
                    <span
                      role="img"
                      aria-label={gt`Has its own list`}
                      className="ms-1.5 inline-block size-1.5 rounded-full bg-primary align-[2px] forced-colors:bg-[Highlight]"
                    />
                  ) : null}
                </span>
              </Toggle>
            ))}
          </ToggleGroup>
          <p className="mb-0.5 text-xs text-muted-foreground">
            {machine === undefined ? (
              ownNames.length === 0 ? (
                gt`Every machine uses this list.`
              ) : ownNames.length === 1 ? (
                gt`${{ machine: ownNames[0]!.label }} has its own list.`
              ) : (
                gt`${{
                  machines: joinNames(
                    ownNames.map(({ label }) => label),
                    m,
                  ),
                }} have their own lists.`
              )
            ) : own.has(machine.environmentId) ? (
              <>
                {gt`${{ machine: machine.label }} has its own list.`}{" "}
                <Button
                  size="micro"
                  variant="link"
                  onClick={() => onUseEverywhereList(machine.environmentId)}
                >
                  <T>Use the same as everywhere</T>
                </Button>
              </>
            ) : (
              gt`Same as everywhere. Change anything to give ${{ machine: machine.label }} its own list.`
            )}
            {isOff ? (
              <>
                {" "}
                {gt`${{ machine: machine?.label ?? "" }} is off and gets changes when it is back.`}
              </>
            ) : null}
          </p>
        </>
      ) : null}

      {shown.length === 0 ? (
        <p className="px-1.5 py-1 text-sm text-muted-foreground">
          <T>No models in the picker.</T>
        </p>
      ) : (
        <DndContext
          sensors={sensors}
          modifiers={[restrictToVerticalAxis]}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={shown.map((model) => model.slug)}
            strategy={verticalListSortingStrategy}
          >
            {shown.map((model) => {
              const starred = list.starred.includes(model.slug);
              return (
                <ShownModel
                  key={model.slug}
                  model={model}
                  only={only(model.slug)}
                  starred={starred}
                  onEdit={
                    model.isCustom && !isOff
                      ? () => onEditCustomModel(scope, model.slug)
                      : undefined
                  }
                  onStar={() => save((now) => starModel(now, model.slug, !starred))}
                  onTakeOut={
                    // A model added by name is part of the account, which only its machine can change.
                    model.isCustom && isOff
                      ? undefined
                      : () =>
                          model.isCustom
                            ? onRemoveCustomModel(scope, model.slug)
                            : save((now) => takeModelOut(now, model.slug))
                  }
                />
              );
            })}
          </SortableContext>
        </DndContext>
      )}

      <div className="mt-3 mb-1.5 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-muted-foreground">
            {gt`Not in the picker (${{ count: rest.length }})`}
          </h3>
          {found.length === 0 ? null : (
            <Button
              size="micro"
              variant="link"
              onClick={() => {
                const slugs = found.map(({ slug }) => slug);
                save((now) => putModelsBack(now, slugs));
              }}
            >
              {wanted === "" ? <T>Add all</T> : <T>Add these</T>}
            </Button>
          )}
        </div>
        <div className="w-47.5 max-w-[55%]">
          <Input
            size="compact"
            value={query}
            spellCheck={false}
            placeholder={gt`Find a model`}
            data-passing-text
            aria-label={gt`Find a model`}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
      </div>
      <div className="h-43 overflow-y-auto rounded-lg border border-border p-1">
        {found.length === 0 ? (
          <p className="p-1.5 text-sm text-muted-foreground">
            {rest.length === 0 ? gt`Every model is in the picker.` : gt`No model with that name.`}
          </p>
        ) : (
          found.map((model) => (
            <div key={model.slug} className={MODEL_ROW}>
              <ModelName model={model} only={only(model.slug)} />
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={gt`Add ${{ model: model.name }}`}
                onClick={() => save((now, all) => putModelIn(now, model.slug, all))}
              >
                <PlusIcon />
                <T>Add</T>
              </Button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const MODEL_ROW =
  "flex h-7 items-center gap-2 rounded-md px-1.5 text-sm hover:bg-foreground/6 pointer-coarse:h-11";

function ModelName({
  model,
  only,
}: {
  readonly model: ServerProviderModel;
  readonly only: string | undefined;
}) {
  return (
    <span className="min-w-0 flex-1 truncate">
      <SharedTooltipTrigger
        render={<span dir="auto" />}
        label={<code className="font-mono text-xs">{model.slug}</code>}
        align="start"
      >
        {model.name}
      </SharedTooltipTrigger>
      {only ? <span className="ms-2 text-xs text-muted-foreground">{only}</span> : null}
    </span>
  );
}

function ShownModel({
  model,
  only,
  starred,
  onEdit,
  onStar,
  onTakeOut,
}: {
  readonly model: ServerProviderModel;
  readonly only: string | undefined;
  readonly starred: boolean;
  /** Only a model added by name has something to edit. */
  readonly onEdit: (() => void) | undefined;
  readonly onStar: () => void;
  readonly onTakeOut: (() => void) | undefined;
}) {
  const gt = useGT();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: model.slug });
  return (
    <div
      ref={setNodeRef}
      data-model-slug={model.slug}
      style={{ transform: DndCSS.Translate.toString(transform), transition }}
      className={cn(MODEL_ROW, isDragging && "relative z-10 bg-background shadow-sm")}
    >
      <span className="flex touch-none">
        <Button
          ref={setActivatorNodeRef}
          size="icon-micro"
          variant="ghost-muted"
          {...attributes}
          {...listeners}
          aria-label={gt`Move ${{ model: model.name }}`}
        >
          <GripVerticalIcon aria-hidden />
        </Button>
      </span>
      <ModelName model={model} only={only} />
      {onEdit ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Edit ${{ model: model.name }}`}
          onClick={onEdit}
        >
          <PencilIcon />
        </Button>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-pressed={starred}
        aria-label={gt`Star ${{ model: model.name }}`}
        onClick={onStar}
      >
        <StarIcon className={cn(starred && "fill-current text-warning")} />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Take ${{ model: model.name }} out`}
        disabled={onTakeOut === undefined}
        onClick={onTakeOut}
      >
        <XIcon />
      </Button>
    </div>
  );
}
