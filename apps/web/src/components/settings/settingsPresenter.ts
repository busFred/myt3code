import { type ComponentType, createContext, type ReactNode } from "react";

/**
 * How the settings window draws rows and sections of these panels in its own look. Without one,
 * a panel draws itself.
 */
export interface SettingsPresenter {
  readonly Row: ComponentType<{
    readonly id: string | undefined;
    readonly title: ReactNode;
    readonly description: ReactNode;
    readonly status: ReactNode;
    readonly reset: ReactNode;
    readonly control: ReactNode;
    readonly children: ReactNode;
  }>;
  readonly Section: ComponentType<{
    readonly title: ReactNode;
    readonly description: ReactNode;
    readonly action: ReactNode;
    readonly children: ReactNode;
  }>;
}

export const SettingsPresenterContext = createContext<SettingsPresenter | null>(null);
