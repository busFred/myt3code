import { useAtomValue } from "@effect/atom-react";
import { EVERYWHERE, type EverywhereScope, sameValue } from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { cn } from "~/lib/utils";

import { settingsStayHereAtom } from "../machines/otherMachines";
import { SettingsStayHere } from "../machines/WhoseMachines";
import { differentForText, type SettingPlaces } from "./scopes";
import {
  DifferenceControl,
  type SettingKind,
  showsOwnControl,
  useSettingValueText,
} from "./settingKinds";

/**
 * A row's ⋯ button, and the line that says where the setting differs; both open the window that
 * lists projects and machines. For `Row`'s `more` and `note`.
 */
export function useDifferences({
  name,
  kind,
  places,
  standard,
  of,
  onChange,
}: {
  readonly name: string;
  readonly kind: SettingKind;
  readonly places: SettingPlaces;
  /** T3 Code's own value, to go back to. */
  readonly standard?: Schema.Json | undefined;
  /** As the registry's `differs`: "computer" is an app's setting, which goes by computer. */
  readonly of: "project" | "machine" | "computer";
  readonly onChange: (scope: EverywhereScope, value: Schema.Json | undefined) => void;
}): { readonly more: ReactNode; readonly note: ReactNode } {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const stayHere = useAtomValue(settingsStayHereAtom);
  const { everywhere } = places;
  const different = differentForText(places.differentFor);
  const nowhere = places.machines.length < 2 && (of !== "project" || places.projects.length === 0);
  const changed =
    everywhere !== undefined && standard !== undefined && !sameValue(everywhere, standard);
  if (everywhere === undefined || (nowhere && !changed && !open && !stayHere))
    return { more: null, note: null };
  return {
    more: (
      <>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={nowhere ? gt`More for ${{ name }}` : gt`Make ${{ name }} different for some`}
          title={nowhere ? gt`More` : gt`Make it different for some`}
          onClick={() => setOpen(true)}
        >
          <EllipsisIcon />
        </Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogPopup className="max-w-107.5" showCloseButton={false}>
            <DifferencesList
              name={name}
              kind={kind}
              places={places}
              everywhere={everywhere}
              standard={changed ? standard : undefined}
              of={of}
              stayHere={stayHere}
              onChange={onChange}
              onDone={() => setOpen(false)}
            />
          </DialogPopup>
        </Dialog>
      </>
    ),
    note:
      different === null ? null : (
        <button
          type="button"
          className="cursor-pointer rounded-sm text-start text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
          onClick={() => setOpen(true)}
        >
          {m(different)}
        </button>
      ),
  };
}

function DifferencesList({
  name,
  kind,
  places,
  everywhere,
  standard,
  of,
  stayHere,
  onChange,
  onDone,
}: {
  readonly name: string;
  readonly kind: SettingKind;
  readonly places: SettingPlaces;
  readonly everywhere: Schema.Json;
  /** Only while the value differs from it. */
  readonly standard: Schema.Json | undefined;
  readonly of: "project" | "machine" | "computer";
  readonly onChange: (scope: EverywhereScope, value: Schema.Json | undefined) => void;
  /** Other machines are known, but nothing is shared with them. */
  readonly stayHere: boolean;
  readonly onDone: () => void;
}) {
  const textOf = useSettingValueText(kind);
  const hasPlaces = places.machines.length > 1 || (of === "project" && places.projects.length > 0);
  const line = (
    key: string,
    label: string,
    value: Schema.Json | undefined,
    scope: EverywhereScope,
    hint?: ReactNode,
  ) => (
    <li key={key}>
      <div className="flex min-h-8 items-center gap-2.5 px-0.5 text-sm">
        <span className={cn("min-w-0 flex-1 truncate", value !== undefined && "font-semibold")}>
          {label}
          {hint ? (
            <span className="ms-2 text-xs font-normal text-muted-foreground">{hint}</span>
          ) : null}
        </span>
        <DifferenceControl
          kind={kind}
          name={label}
          value={value}
          everywhere={everywhere}
          onChange={(next) => onChange(scope, next)}
        />
      </div>
      {kind.kind === "own" && value !== undefined && showsOwnControl(kind, value) ? (
        <div className="flex justify-end pb-1.5">
          {kind.control({
            value,
            onChange: (next) => onChange(scope, next),
            disabled: false,
            place: scope,
          })}
        </div>
      ) : null}
    </li>
  );
  return (
    <div className="flex min-h-0 flex-col px-4.5 py-4">
      <div className="flex items-center justify-between gap-3">
        <DialogTitle className="min-w-0">{name}</DialogTitle>
        <Button size="sm" variant="outline" data-slot="dialog-action" onClick={onDone}>
          <T>Done</T>
        </Button>
      </div>
      <p className="mt-0.5 text-xs leading-4.25 text-muted-foreground">
        <T>
          Everywhere:{" "}
          <b className="font-semibold text-foreground">
            <Var>{textOf(everywhere)}</Var>
          </b>
          .
        </T>
        {hasPlaces ? (
          <>
            {" "}
            <T>Pick only what should be different.</T>
          </>
        ) : null}
      </p>
      {stayHere ? <SettingsStayHere className="mt-3" /> : null}
      {standard === undefined ? null : (
        <div className="mt-2">
          <Button
            size="xs"
            variant="outline"
            title={textOf(standard)}
            onClick={() => onChange(EVERYWHERE, standard)}
          >
            <T>Back to T3 Code's default</T>
          </Button>
        </div>
      )}
      <div className="mt-1 min-h-0 overflow-y-auto">
        {of === "project" && places.projects.length > 0 ? (
          <>
            <h3 className="mt-3 mb-1 text-sm font-semibold text-muted-foreground">
              <T>Projects</T>
            </h3>
            <ul>
              {places.projects.map(({ key, label, value, fromFile }) =>
                line(
                  key,
                  label,
                  value,
                  { kind: "project", key },
                  fromFile ? <T>from t3.json</T> : undefined,
                ),
              )}
            </ul>
          </>
        ) : null}
        {/* One machine has nothing to differ from. */}
        {places.machines.length < 2 ? null : (
          <h3 className="mt-3 mb-1 text-sm font-semibold text-muted-foreground">
            {of === "computer" ? <T>Computers</T> : <T>Machines</T>}
          </h3>
        )}
        <ul>
          {(places.machines.length < 2 ? [] : places.machines).map(({ id, label, value, here }) =>
            line(
              id,
              label,
              value,
              { kind: "machine", id },
              here && of === "computer" ? <T>this one</T> : undefined,
            ),
          )}
        </ul>
      </div>
      {of === "project" && places.machines.length > 1 ? (
        <p className="mt-2 text-xs leading-4.25 text-muted-foreground">
          <T>If a project and a machine both differ, the project wins.</T>
        </p>
      ) : null}
    </div>
  );
}
