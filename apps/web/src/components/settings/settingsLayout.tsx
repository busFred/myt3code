import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  InfoIcon,
  Undo2Icon,
  EyeOffIcon,
  MonitorSmartphoneIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { T, useGT, msg, mSource as m } from "gt-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ComponentPropsWithoutRef,
  type ReactNode,
  useContext,
  useId,
  Children,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  useState,
} from "react";
import { SettingsGroup } from "./SettingsGroup";
import { textDirection } from "../../textDirection";
import {
  usePrimaryEnvironmentId,
  usePrimaryEnvironment,
  readEnvironments,
  useEnvironments,
} from "../../state/environments";
import {
  useEnvironmentScope,
  useEnvironmentsWithScope,
  readEnvironmentScope,
} from "../../state/session";
import { useServerConfigs } from "../../state/entities";
import {
  PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE,
  usePrimarySettingsAvailable,
  prepareDeviceSettingsShare,
  type SharedDeviceSettingKey,
  useLayoutMode,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { WorkspacePageContainer, type WorkspacePageWidth } from "../WorkspacePageContainer";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeSentence } from "./SettingsScopeSentence";
import {
  isProjectScopedSettingKey,
  listProjectOverrides,
  overrideChangesField,
  type ProjectOverrideEntry,
  type ScopedSettingsTarget,
  scopedSettingsAreMixed,
  scopedSettingsSource,
  type SettingField,
  isConnectedWithConfig,
} from "./scopedSettings";
import {
  useClearProjectOverrides,
  useClearScopedSettings,
  useCopyScopedSettings,
} from "./useScopedSettings";
import {
  isEnvironmentSettingCustomized,
  SettingInheritance,
  type SettingInheritanceState,
  type SettingOverridingProject,
} from "./SettingInheritance";
import { SettingsEditorCategory, SettingsRowLook } from "./SettingsEditorContext";
import { SettingsPresenterContext } from "./settingsPresenter";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";

const EMPTY_SETTING_KEYS: readonly (keyof ServerSettings)[] = [];
const EMPTY_MANAGED_PATHS: readonly string[] = [];

declare module "@tanstack/react-router" {
  interface HistoryState {
    settingsTargetHighlight?: boolean;
  }
}

interface SettingsSearchTargetContextValue {
  readonly targetId: string | null;
  readonly highlightTarget: boolean;
  readonly onTargetHandled: () => void;
}

const noop = () => undefined;
const SettingsSearchTargetContext = createContext<SettingsSearchTargetContextValue>({
  targetId: null,
  highlightTarget: true,
  onTargetHandled: noop,
});

function SettingsSearchTargetProvider({
  targetId,
  highlightTarget = true,
  onTargetHandled = noop,
  children,
}: {
  targetId: string | null;
  highlightTarget?: boolean;
  onTargetHandled?: () => void;
  children: ReactNode;
}) {
  const value = { targetId, highlightTarget, onTargetHandled };
  return <SettingsSearchTargetContext value={value}>{children}</SettingsSearchTargetContext>;
}

let pendingTargetScroll: AbortController | undefined;

function scrollAndFocusSettingsTarget(target: HTMLElement, highlight = true): void {
  pendingTargetScroll?.abort();
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const markedScrollTarget =
    typeof target.querySelector === "function"
      ? target.querySelector<HTMLElement>(":scope > [data-settings-scroll-target]")
      : null;
  const scrollTarget =
    markedScrollTarget ??
    (target.tagName === "SECTION" && target.firstElementChild
      ? (target.firstElementChild as HTMLElement)
      : target);

  const scroll = () =>
    scrollTarget.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "center",
    });
  scroll();
  const panel = target.parentElement?.closest<HTMLElement>(
    '[data-slot="collapsible-panel"][data-open]',
  );
  const heightTransition = () =>
    panel
      ?.getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition && animation.transitionProperty === "height",
      );
  if (panel && (panel.hasAttribute("data-starting-style") || heightTransition())) {
    const controller = new AbortController();
    pendingTargetScroll = controller;
    const { signal } = controller;
    const finishScroll = () => {
      if (signal.aborted) return;
      controller.abort();
      if (
        panel.hasAttribute("data-open") &&
        target.isConnected &&
        document.activeElement === target
      ) {
        scroll();
      }
    };
    const waitForHeight = () => {
      const transition = heightTransition();
      if (transition) {
        void transition.finished.then(finishScroll, () => controller.abort());
      } else {
        finishScroll();
      }
    };
    // Base UI clears the starting style before the height transition finishes.
    if (panel.hasAttribute("data-starting-style")) {
      const observer = new MutationObserver(() => {
        if (!panel.hasAttribute("data-starting-style")) {
          observer.disconnect();
          waitForHeight();
        }
      });
      observer.observe(panel, { attributes: true, attributeFilter: ["data-starting-style"] });
      signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    } else {
      waitForHeight();
    }
    target.addEventListener("blur", () => controller.abort(), { once: true, signal });
  }
  target.focus({ preventScroll: true });
  target.classList.remove("settings-search-target-pulse");
  if (!highlight || prefersReducedMotion) return;
  void target.offsetWidth;
  target.classList.add("settings-search-target-pulse");
  target.addEventListener("blur", () => target.classList.remove("settings-search-target-pulse"), {
    once: true,
  });
}

export function useSettingsSearchTargetId(): string | null {
  return useContext(SettingsSearchTargetContext).targetId;
}

export function useSettingsSearchTarget<T extends HTMLElement>(id: string | undefined) {
  const { targetId, highlightTarget, onTargetHandled } = useContext(SettingsSearchTargetContext);
  const isSearchTarget = id !== undefined && id === targetId;
  const targetRef = (target: T | null) => {
    if (target && isSearchTarget) {
      scrollAndFocusSettingsTarget(target, highlightTarget);
      onTargetHandled();
    }
  };

  return targetRef;
}

export function SettingsSearchTarget({
  children,
  // `searchableSetting` names the target for search; as an HTML title it shows a native tooltip.
  title: _searchTitle,
  ...targetProps
}: ComponentPropsWithoutRef<"div">) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(targetProps.id);
  return (
    <div {...targetProps} ref={targetRef} tabIndex={targetProps.id ? -1 : targetProps.tabIndex}>
      {children}
    </div>
  );
}

// Settings pickers reuse composer controls but match the bordered selects beside them.
export const SETTINGS_PICKER_TRIGGER_CLASSNAME =
  "min-w-0 max-w-none shrink-0 border-input bg-background font-normal text-foreground shadow-xs/5 hover:bg-accent/50 dark:bg-input/32 [&_svg[data-composer-control-chevron]]:stroke-[1.75] [&_svg[data-composer-control-chevron]]:opacity-70";

export function PolicyTooltip({ children }: { readonly children: string }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        delay={200}
        render={
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt`Background policy details`}
          >
            <InfoIcon className="size-3.5" />
          </Button>
        }
      />
      <TooltipPopup side="top">{children}</TooltipPopup>
    </Tooltip>
  );
}

export function SettingsSection({
  title,
  hideTitle = false,
  icon,
  titleAction,
  headerAction,
  description,
  variant = "grouped",
  children,
  className,
  ...sectionProps
}: Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title: ReactNode;
  hideTitle?: boolean;
  icon?: ReactNode;
  titleAction?: ReactNode;
  headerAction?: ReactNode;
  /** A line under the title on what the section is for, when its rows don't say. */
  description?: ReactNode;
  variant?: "grouped" | "plain";
  children: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLElement>(sectionProps.id);
  const editor = useContext(SettingsEditorCategory) !== null;
  const presenter = useContext(SettingsPresenterContext);
  if (presenter) {
    return (
      <presenter.Section
        title={hideTitle ? null : title}
        description={description}
        action={titleAction || headerAction ? [titleAction, headerAction] : null}
      >
        {children}
      </presenter.Section>
    );
  }

  return (
    <section
      {...sectionProps}
      ref={targetRef}
      data-settings-tree-section={editor ? "" : undefined}
      tabIndex={sectionProps.id ? -1 : sectionProps.tabIndex}
      className={cn(editor ? "space-y-1" : !hideTitle && "space-y-2.5", className)}
    >
      {hideTitle && !editor ? (
        <h2 className="sr-only">{title}</h2>
      ) : (
        <div
          data-settings-scroll-target
          className="flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4"
        >
          <div className="flex min-w-0 items-center gap-1">
            <h2
              data-settings-tree-label={editor ? title : undefined}
              className={cn(
                "flex min-h-7 items-center gap-2 font-semibold text-foreground",
                editor ? "text-sm" : "text-base",
              )}
            >
              {icon}
              <span dir={typeof title === "string" ? textDirection(title) : undefined}>
                {title}
              </span>
            </h2>
            {editor && description && isPlainDescription(description) ? (
              <SettingsDescriptionTooltip description={description} />
            ) : null}
            {titleAction}
          </div>
          {headerAction ? (
            <div className="flex min-h-7 min-w-7 items-center justify-end">{headerAction}</div>
          ) : null}
          {description && !(editor && isPlainDescription(description)) ? (
            <p className="w-full text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
      )}
      <SettingsGroup
        data-settings-scroll-target={hideTitle && !editor ? "" : undefined}
        variant={variant}
      >
        {children}
      </SettingsGroup>
    </section>
  );
}

export function SettingsUnavailableGroup({
  children,
  message,
}: {
  children: ReactNode;
  message?: ReactNode;
}) {
  if (message === undefined) return children;

  return (
    <div className="border-border/60 bg-muted/20 py-1.5">
      <div className="flex items-start gap-2 px-3 py-2 text-xs leading-relaxed text-muted-foreground sm:px-4">
        <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
        <p>{message}</p>
      </div>
      <div className="[&_h3]:opacity-64 [&_p]:opacity-64">{children}</div>
    </div>
  );
}

function projectOverrides(
  context: ReturnType<typeof useOptionalSettingsScope>,
  scopedKeys: ReadonlyArray<keyof ServerSettings>,
  field: SettingField | undefined,
): SettingOverridingProject[] {
  if (context === null || scopedKeys.length === 0) return [];
  return listProjectOverrides(context.connectedEnvironments, scopedKeys, field).flatMap((entry) => {
    const group = context.groups.find((candidate) =>
      candidate.memberProjects.some(
        (member) => member.environmentId === entry.environmentId && member.id === entry.projectId,
      ),
    );
    if (!group) return [];
    return [
      {
        ...entry,
        label: group.displayName,
        open: () =>
          context.selectScope({
            project: group.projectKey,
            ...(context.search.machine ? { machine: context.search.machine } : {}),
          }),
      },
    ];
  });
}

function isPlainDescription(description: ReactNode): boolean {
  return (
    typeof description === "string" ||
    (isValidElement<{ children?: ReactNode }>(description) &&
      description.type === T &&
      Children.toArray(description.props.children).every((child) => typeof child === "string"))
  );
}

function LayoutNotice({ onlyLayout }: { onlyLayout: "native" | "vscode" }) {
  const layout = useLayoutMode();
  const gt = useGT();
  if (layout === onlyLayout) return null;
  const label =
    layout === "native"
      ? gt`Not used in the Native layout`
      : gt`Not used in the VS Code-like layout`;
  return (
    <SettingsInfoPopover
      label={label}
      render={<Button size="icon-micro" variant="ghost-muted" aria-label={label} />}
    >
      <EyeOffIcon aria-hidden className="size-3" />
    </SettingsInfoPopover>
  );
}

export function SettingsDescriptionTooltip({
  description,
  id,
}: {
  description: ReactNode;
  id?: string | undefined;
}) {
  return (
    <SettingsInfoPopover
      label={description}
      render={<Button size="icon-micro" variant="ghost-muted" />}
    >
      <InfoIcon aria-hidden className="size-3" />
      <span id={id} className="sr-only">
        {description}
      </span>
    </SettingsInfoPopover>
  );
}

function SettingsInfoPopover({
  label,
  render,
  children,
}: {
  label: ReactNode;
  render: ReactElement;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={label}
        disabled={open}
        render={<PopoverTrigger render={render} />}
      >
        {children}
      </SharedTooltipTrigger>
      <PopoverPopup side="top" width="sm" tooltipStyle>
        {label}
      </PopoverPopup>
    </Popover>
  );
}

export function SettingsRow(props: ComponentProps<typeof SettingsPageRow>) {
  const drawRow = useContext(SettingsRowLook);
  return drawRow === null ? <SettingsPageRow {...props} /> : drawRow(props);
}

function SettingsPageRow({
  onlyLayout,
  descriptionAsTooltip = false,
  descriptionId,
  title,
  description,
  status,
  resetAction,
  onResetOverride,
  control,
  blockControl = false,
  serverScoped = false,
  devicePreference = false,
  settingKeys = EMPTY_SETTING_KEYS,
  managedPaths = EMPTY_MANAGED_PATHS,
  settingField,
  mixed: mixedOverride,
  managed,
  acrossMachines,
  shareDeviceSettings,
  children,
  className,
  ...rowProps
}: Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  onlyLayout?: "native" | "vscode";
  descriptionAsTooltip?: boolean;
  descriptionId?: string | undefined;
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  resetAction?: ReactNode;
  onResetOverride?: () => void;
  control?: ReactNode;
  blockControl?: boolean;
  serverScoped?: boolean;
  /** Saved on this device, so a project cannot override it and the row is read-only there. */
  devicePreference?: boolean;
  settingKeys?: readonly (keyof ServerSettings)[];
  /** Dot paths inside a setting, such as `storageCleanup.logsAfterDays`, an administrator can lock. */
  managedPaths?: readonly string[];
  /** The fields of an object setting this row edits, shown in the value source popover. */
  settingField?: SettingField;
  mixed?: boolean;
  /** Why an administrator's policy turns this row's control off, from the contract's denial helpers. */
  managed?: string | undefined;
  /** Gives the other machines this row's value; offered only where the row's own control is. */
  acrossMachines?: ({ readonly label: string } & AcrossMachinesAction) | undefined;
  shareDeviceSettings?: SharedDeviceSettingKey | readonly SharedDeviceSettingKey[];
  children?: ReactNode;
}) {
  const gt = useGT();
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(rowProps.id);
  const titleId = useId();
  const editor = useContext(SettingsEditorCategory) !== null;
  const inlineControl = editor && !blockControl;
  const tooltipDescription =
    editor && (descriptionAsTooltip || isPlainDescription(description)) ? description : undefined;
  const {
    reason: inertReason,
    unavailable,
    writable,
    context,
    canWriteSettings,
    isProjectScope,
    scopedKeys,
  } = useSettingsControlLock({
    serverScoped,
    devicePreference,
    settingKeys,
    managedPaths,
    managed,
  });
  const clearOverrides = useClearScopedSettings();
  const clearProjectOverrides = useClearProjectOverrides();
  const copyScopedSettings = useCopyScopedSettings();
  const mixed =
    mixedOverride ?? (context !== null && scopedSettingsAreMixed(context.targets, settingKeys));
  const environmentSettingsById = new Map(
    (context?.connectedEnvironments ?? []).flatMap((environment) =>
      environment.serverConfig
        ? [[environment.environmentId, environment.serverConfig.settings] as const]
        : [],
    ),
  );
  // A project override that leaves this row's fields alone is inherited for this row.
  const source =
    context && isProjectScope
      ? scopedSettingsSource(
          context.targets.map((target) => ({
            sources: Object.fromEntries(
              scopedKeys.map((key) => [
                key,
                target.sources[key] === "project" &&
                !overrideChangesField(
                  target.settings[key],
                  environmentSettingsById.get(target.environmentId)?.[key],
                  settingField,
                )
                  ? "environment"
                  : target.sources[key],
              ]),
            ) as ScopedSettingsTarget["sources"],
          })),
          scopedKeys,
        )
      : null;
  const inheritedFrom =
    source === "environment" && context?.scope.environmentIds.length === 1
      ? (context.environments.find(
          (environment) => environment.environmentId === context.scope.environmentIds[0],
        )?.label ?? null)
      : null;
  const overridingProjects = isProjectScope
    ? []
    : projectOverrides(context, scopedKeys, settingField);
  const renderedReset = !writable ? null : isProjectScope && scopedKeys.length > 0 ? (
    source === "project" || source === "mixed" ? (
      <SettingResetButton
        ariaLabel={
          typeof title === "string"
            ? gt`Reset ${{ title }} to default`
            : gt`Reset override to default`
        }
        tooltip={gt`Reset to inherited value`}
        onClick={() =>
          onResetOverride ? onResetOverride() : clearOverrides(scopedKeys, settingField)
        }
      />
    ) : null
  ) : (
    resetAction
  );
  const renderedCopy = !writable ? null : acrossMachines ? (
    <UseOnAllMachinesButton
      label={acrossMachines.label}
      onClick={acrossMachines.onCopy}
      hazard={acrossMachines.hazard}
    />
  ) : shareDeviceSettings !== undefined && typeof title === "string" ? (
    <UseOnAllDevicesButton label={title} settingKeys={shareDeviceSettings} />
  ) : null;
  const renderedControl =
    inertReason !== undefined && control ? (
      <SettingsInertControl
        reason={inertReason}
        labelledBy={titleId}
        className="w-full @min-[32rem]/settings-row:w-auto"
      >
        {control}
      </SettingsInertControl>
    ) : (
      control
    );
  const customized =
    context !== null &&
    settingKeys.some((key) =>
      context.targets.some((candidate) => {
        const environmentSettings = environmentSettingsById.get(candidate.environmentId);
        return (
          environmentSettings !== undefined &&
          isEnvironmentSettingCustomized(environmentSettings, key, settingField)
        );
      }),
    );
  const inheritance: { state: SettingInheritanceState; summary: string } = mixed
    ? { state: "mixed", summary: gt`Mixed across selected environments` }
    : source === "project"
      ? { state: "overridden", summary: gt`Overridden for this project` }
      : source === "t3.json"
        ? { state: "inherited", summary: gt`Inherited from the repository's t3.json` }
        : source === "environment" && scopedKeys.length > 0
          ? {
              state: "inherited",
              summary:
                inheritedFrom === null
                  ? gt`Inherited from environment`
                  : gt`Inherited from ${{ environment: inheritedFrom }}`,
            }
          : customized
            ? { state: "environment", summary: gt`Set on the environment` }
            : { state: "default", summary: gt`Built-in default` };
  const renderedInheritance =
    context && serverScoped && settingKeys.length > 0 ? (
      <SettingInheritance
        state={inheritance.state}
        summary={inheritance.summary}
        targets={context.targets}
        environments={context.connectedEnvironments}
        keys={settingKeys}
        field={settingField}
        // Actions save together with their shortcuts, on their own page.
        canApplyToAll={writable && !settingKeys.includes("defaultProjectScripts")}
        overridingProjects={overridingProjects}
        {...(canWriteSettings
          ? {
              onClearOverrides: (entries: readonly ProjectOverrideEntry[]) =>
                clearProjectOverrides(entries, scopedKeys, settingField),
            }
          : {})}
        {...(!writable
          ? {}
          : {
              copyToAllMachines: (source: ServerSettings) =>
                copyScopedSettings(settingKeys, source, settingField),
            })}
      />
    ) : null;
  const presenter = useContext(SettingsPresenterContext);
  if (presenter) {
    return (
      <presenter.Row
        id={rowProps.id}
        title={title}
        description={description}
        status={status}
        reset={renderedReset}
        control={renderedControl}
      >
        {unavailable && children ? (
          <div inert className="opacity-50">
            {children}
          </div>
        ) : (
          children
        )}
      </presenter.Row>
    );
  }
  const details = (
    <>
      {description && tooltipDescription === undefined ? (
        <p
          id={descriptionId}
          className="max-w-2xl text-pretty text-xs leading-normal text-muted-foreground"
        >
          {description}
        </p>
      ) : null}
      {status && !inlineControl ? (
        <div className="pt-0.5 text-xs text-muted-foreground">{status}</div>
      ) : null}
    </>
  );

  return (
    <div
      {...rowProps}
      ref={targetRef}
      tabIndex={rowProps.tabIndex ?? -1}
      data-slot="settings-row"
      className={cn(
        "group/settings-row @container/settings-row px-3 sm:px-4 aria-disabled:opacity-64 aria-disabled:[&_*]:text-muted-foreground",
        editor
          ? cn("[--settings-row-text-size:13px]", children && "pb-1")
          : cn("rounded-xl", children ? "pt-3 pb-1" : "py-3"),
        className,
      )}
    >
      <div
        className={cn(
          editor
            ? inlineControl
              ? "flex flex-wrap items-center gap-x-3"
              : "flex flex-col gap-1"
            : "flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8",
        )}
      >
        <div
          className={cn(
            "min-w-0 flex-1",
            inlineControl ? "flex basis-28 flex-wrap items-center gap-x-2" : "space-y-1",
          )}
        >
          <div
            className={cn(
              "flex items-center gap-1.5",
              editor ? "min-h-7 min-w-0 max-w-full" : "min-h-5",
            )}
          >
            <h3
              id={titleId}
              className={cn(
                "min-w-0 text-foreground",
                editor
                  ? "truncate text-(length:--settings-row-text-size) font-semibold"
                  : "text-sm font-medium",
              )}
            >
              {title}
            </h3>
            {onlyLayout ? <LayoutNotice onlyLayout={onlyLayout} /> : null}
            {tooltipDescription ? (
              <SettingsDescriptionTooltip id={descriptionId} description={tooltipDescription} />
            ) : null}
            {renderedReset ? (
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                {renderedReset}
              </span>
            ) : null}
            {renderedCopy ? (
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                {renderedCopy}
              </span>
            ) : null}
            {renderedInheritance ? (
              <span
                className={cn(
                  "inline-flex h-5 w-5 shrink-0 items-center justify-center",
                  // Values set right here explain nothing new, so their marker waits for hover or focus.
                  (inheritance.state === "default" || inheritance.state === "environment") &&
                    overridingProjects.length === 0 &&
                    "opacity-0 group-hover/settings-row:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100",
                )}
              >
                {renderedInheritance}
              </span>
            ) : null}
          </div>
          {inlineControl && status ? (
            <div className="min-w-0 text-left text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {status}
            </div>
          ) : null}
          {inlineControl ? null : details}
        </div>
        {renderedControl ? (
          <div
            className={cn(
              "flex min-w-0 items-center gap-2 @min-[32rem]/settings-row:[&_[data-slot=select-trigger]]:min-w-40",
              inlineControl ? "ms-auto max-w-full justify-end" : "w-full shrink-0",
              !editor && "@min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end",
            )}
          >
            {renderedControl}
          </div>
        ) : null}
      </div>
      {inlineControl ? details : null}
      {unavailable && children ? (
        <div inert className="opacity-50">
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

/** Why a settings control can't act right now, or undefined when it can; shared with controls outside a `SettingsRow`. */
export function useSettingsControlLock({
  serverScoped = false,
  devicePreference = false,
  settingKeys = EMPTY_SETTING_KEYS,
  managedPaths = EMPTY_MANAGED_PATHS,
  managed,
}: {
  serverScoped?: boolean | undefined;
  devicePreference?: boolean | undefined;
  settingKeys?: readonly (keyof ServerSettings)[] | undefined;
  managedPaths?: readonly string[] | undefined;
  managed?: string | undefined;
}) {
  const gt = useGT();
  const primarySettingsAvailable = usePrimarySettingsAvailable();
  const context = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryCanWrite = useEnvironmentScope(primaryEnvironmentId, AuthSettingsWriteScope);
  const writableIds = useEnvironmentsWithScope(
    context?.connectedEnvironments ?? [],
    AuthSettingsWriteScope,
  );
  const canWriteSettings = context
    ? context.connectedEnvironments.length > 0 &&
      context.connectedEnvironments.every((target) => writableIds.has(target.environmentId))
    : primaryCanWrite;
  const serverConfigs = useServerConfigs();
  // An administrator's lock on any target wins over every other reason a control is inert.
  const lockablePaths = [...settingKeys, ...managedPaths];
  const managedBy =
    lockablePaths.length === 0
      ? undefined
      : (context
          ? context.connectedEnvironments.map((environment) => environment.serverConfig)
          : [primaryEnvironmentId === null ? undefined : serverConfigs.get(primaryEnvironmentId)]
        )
          .map((config) => config?.managedPolicy)
          .find(
            (policy) =>
              policy !== undefined &&
              lockablePaths.some((path) => isManagedSettingPath(policy, path)),
          )?.organization;
  const isProjectScope =
    context !== null && (context.scope.kind === "project" || context.scope.kind === "checkout");
  const scopedKeys = settingKeys.filter(isProjectScopedSettingKey);
  const environmentWide = isProjectScope && serverScoped && scopedKeys.length === 0;
  const deviceReadOnly = isProjectScope && devicePreference;
  const unavailable =
    serverScoped &&
    (!canWriteSettings ||
      !(context ? context.connectedEnvironments.length > 0 : primarySettingsAvailable));
  const lackingPermissionMessage = () => {
    const environments = context
      ? context.connectedEnvironments
          .filter((target) => !writableIds.has(target.environmentId))
          .map((target) => target.label)
          .join(", ")
      : primaryEnvironment?.label;
    return environments
      ? gt`This connection lacks permission to change settings on ${{ environments }}.`
      : context
        ? gt`This connection lacks permission to change settings on the selected environment.`
        : gt`This connection lacks permission to change settings on the primary environment.`;
  };
  const reason =
    managed ??
    (managedBy !== undefined
      ? gt`Managed by ${{ organization: managedBy }}.`
      : unavailable
        ? !(context ? context.connectedEnvironments.length > 0 : primarySettingsAvailable)
          ? context?.configPending
            ? gt`Loading…`
            : context && (context.environments.length > 0 || primarySettingsAvailable)
              ? gt`Reconnect the selected environment to change this setting.`
              : PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE
          : lackingPermissionMessage()
        : environmentWide
          ? gt`Environment-wide setting. Select All projects to change it.`
          : deviceReadOnly
            ? gt`Saved on this device. Select All projects to change it.`
            : undefined);
  return {
    reason,
    unavailable,
    writable:
      !unavailable &&
      !environmentWide &&
      !deviceReadOnly &&
      managedBy === undefined &&
      managed === undefined,
    context,
    canWriteSettings,
    isProjectScope,
    scopedKeys,
  };
}

/** Makes a locked settings control inert and shows why on hover and keyboard focus. */
export function SettingsInertControl({
  reason,
  labelledBy,
  className,
  children,
}: {
  reason: string;
  labelledBy?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          role="group"
          aria-disabled="true"
          aria-labelledby={labelledBy}
          aria-description={reason}
          className={cn(
            "flex cursor-not-allowed items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            className,
          )}
        />
      }
      label={reason}
    >
      <div inert className={cn("flex items-center gap-2 opacity-50", className)}>
        {children}
      </div>
    </SharedTooltipTrigger>
  );
}

export function SettingResetButton({
  ariaLabel,
  tooltip,
  disabled = false,
  onClick,
}: {
  ariaLabel: string;
  tooltip?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={(event) => {
              event.stopPropagation();
              // A reset usually unmounts this button. Keep focus beside the setting, or focus
              // recovery sends it to the area's default control and scrolls that into view.
              event.currentTarget.parentElement
                ?.closest<HTMLElement>("[tabindex]")
                ?.focus({ preventScroll: true });
              onClick();
            }}
          >
            <Undo2Icon className="size-3" />
          </Button>
        }
      />
      <TooltipPopup side="top">{tooltip ?? gt`Reset to default`}</TooltipPopup>
    </Tooltip>
  );
}

/** A provider field while the Providers page edits every machine at once. */
export interface FieldAcrossMachines {
  /** The machines hold different values, so the control shows none. */
  readonly mixed: boolean;
  /** The machine whose value a list shows while the machines differ. */
  readonly shownFrom: string;
  /** Sends the key saved on `shownFrom` to the machines without one; asks first. */
  readonly copySavedKey?: (() => void) | undefined;
}

/** The row action for `across`'s saved key, when it has one. */
export function savedKeyCopyAction(
  label: string,
  across: FieldAcrossMachines | undefined,
): ({ readonly label: string } & AcrossMachinesAction) | undefined {
  return across?.copySavedKey ? { label, onCopy: across.copySavedKey, hazard: true } : undefined;
}

/** What pressing a row's "Use on all machines" does. */
export interface AcrossMachinesAction {
  readonly onCopy: () => void;
  /** The action sends a saved key to the other machines, so the button warns and a dialog asks first. */
  readonly hazard?: boolean | undefined;
}

export function UseOnAllMachinesButton({
  label,
  onClick,
  hazard = false,
}: { label: string; onClick: () => void } & Pick<AcrossMachinesAction, "hazard">) {
  const gt = useGT();
  return (
    <SettingsCopyButton
      onClick={onClick}
      hazard={hazard}
      label={
        hazard
          ? gt`Copy the saved key for ${{ label }} to all machines`
          : gt`Use ${{ label }} on all machines`
      }
      tooltip={hazard ? gt`Copy the saved key to all machines` : gt`Use on all machines`}
    />
  );
}

function SettingsCopyButton({
  label,
  tooltip,
  onClick,
  hazard = false,
  disabled = false,
}: {
  label: string;
  tooltip: string;
  onClick: () => void;
  hazard?: boolean;
  disabled?: boolean;
}) {
  const button = (
    <Button
      size="icon-micro"
      variant="ghost-muted"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {hazard ? (
        <TriangleAlertIcon className="size-3 text-destructive" />
      ) : (
        <MonitorSmartphoneIcon className="size-3" />
      )}
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          disabled ? (
            <span className="inline-flex" tabIndex={0}>
              {button}
            </span>
          ) : (
            button
          )
        }
      />
      <TooltipPopup side="top">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

export function UseOnAllDevicesButton({
  label,
  settingKeys,
}: {
  label: string;
  settingKeys: SharedDeviceSettingKey | readonly SharedDeviceSettingKey[];
}) {
  const gt = useGT();
  // In the settings window a setting is the same everywhere by itself.
  const everywhere = useContext(SettingsPresenterContext) !== null;
  const { environments } = useEnvironments();
  const supportsSharing = (environment: (typeof environments)[number]) =>
    isConnectedWithConfig(environment) &&
    environment.serverConfig?.environment.capabilities.sharedDeviceSettings === true;
  const supported = environments.filter(supportsSharing);
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const persist = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const keys = typeof settingKeys === "string" ? [settingKeys] : settingKeys;
  const isShared = supported.some((environment) =>
    keys.some((key) => {
      const entry = environment.serverConfig?.settings.sharedDeviceSettings[key];
      return entry !== undefined && entry.value !== null;
    }),
  );
  const share = async (clear: boolean) => {
    try {
      const targets = readEnvironments().filter(
        (environment) =>
          supportsSharing(environment) &&
          readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope),
      );
      if (targets.length === 0) return;
      const { patch, settle } = await prepareDeviceSettingsShare(keys, clear);
      const outcomes = await Promise.allSettled(
        targets.map(async ({ environmentId }) => persist({ environmentId, input: { patch } })),
      );
      const failed = targets.filter((_, index) => {
        const outcome = outcomes[index];
        if (outcome?.status !== "fulfilled" || outcome.value._tag !== "Success") return true;
        const saved = outcome.value.value.sharedDeviceSettings;
        return Object.entries(patch.sharedDeviceSettings).some(
          ([key, entry]) => saved[key]?.setAt !== entry.setAt,
        );
      });
      settle(failed.length < targets.length);
      if (failed.length === 0) {
        toastManager.add({
          type: "success",
          title: clear ? m(msg("Sharing stopped")) : m(msg("Setting shared with your devices")),
        });
      } else {
        toastManager.add({
          type: "error",
          title:
            failed.length === targets.length
              ? m(msg("Setting not saved"))
              : m(msg("Setting saved on some environments")),
          description: m(
            msg`Could not save on ${{ environments: failed.map((target) => target.label).join(", ") }}.`,
          ),
        });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: m(msg("Setting not saved")),
        description: error instanceof Error ? error.message : m(msg("The save failed. Try again.")),
      });
    }
  };
  if (everywhere) return null;
  if (isShared && writable.size > 0) {
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button size="icon-micro" variant="ghost-muted" aria-label={gt`Sharing ${{ label }}`} />
          }
        >
          <MonitorSmartphoneIcon className="size-3" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => void share(false)}>{gt`Share again`}</MenuItem>
          <MenuItem onClick={() => void share(true)}>{gt`Stop sharing`}</MenuItem>
        </MenuPopup>
      </Menu>
    );
  }
  return (
    <SettingsCopyButton
      label={gt`Use ${{ label }} on all my devices`}
      tooltip={
        supported.length === 0
          ? gt`Update your machines to share settings.`
          : writable.size === 0
            ? gt`This connection lacks permission to change these settings.`
            : gt`Use on all my devices`
      }
      disabled={writable.size === 0}
      onClick={() => void share(false)}
    />
  );
}

/** Shown while the selected environment is connecting or its server config is still arriving. */
export function SettingsLoadingNotice() {
  return (
    <p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner size="sm" tone="muted" aria-hidden />
      <T>Loading…</T>
    </p>
  );
}

export function SettingsPageContainer({
  banner,
  children,
  className,
  width = "readable",
  searchTargetFallbacks,
}: {
  /** Goes above the scope sentence. */
  banner?: ReactNode;
  children: ReactNode;
  className?: string;
  width?: WorkspacePageWidth;
  searchTargetFallbacks?: Readonly<Record<string, string | undefined>>;
}) {
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const highlightTarget = useLocation({
    select: (location) => location.state.settingsTargetHighlight !== false,
  });
  const category = useContext(SettingsEditorCategory);
  const presenter = useContext(SettingsPresenterContext);
  if (presenter) return children;
  const targetId = hash.replace(/^#/, "") || null;
  const clearTargetHash = () => {
    void navigate({
      hash: "",
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  return (
    <SettingsSearchTargetProvider
      targetId={targetId === null ? null : (searchTargetFallbacks?.[targetId] ?? targetId)}
      highlightTarget={highlightTarget}
      onTargetHandled={clearTargetHash}
    >
      <div
        className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
        data-settings-page-scroll
      >
        <WorkspacePageContainer
          width={category === null ? width : "expanded"}
          className={cn(
            "gap-8",
            className,
            category !== null && "gap-4 pt-4 [--settings-row-text-size:13px]",
          )}
        >
          {category === null ? null : (
            <h1 className="px-3 text-2xl font-semibold sm:px-4">{category}</h1>
          )}
          {banner}
          <SettingsScopeSentence />
          {children}
        </WorkspacePageContainer>
      </div>
    </SettingsSearchTargetProvider>
  );
}

export function scrollToSettingsTarget(
  targetId: string,
  { highlight = true }: { readonly highlight?: boolean } = {},
): boolean {
  const target = document.getElementById(targetId);
  if (!target) return false;
  scrollAndFocusSettingsTarget(target, highlight);
  return true;
}
