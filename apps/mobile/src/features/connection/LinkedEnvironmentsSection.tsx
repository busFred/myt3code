import { useGT, plural, part } from "gt-react-native";
import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { AuthAccessReadScope, isNeverExpiring } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useContext, useState } from "react";
import { AppState, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { environmentPresentations } from "../../state/presentation";
import { connectLinkedMachine, forgetRemovedEnvironment } from "./LinkedEnvironmentAutoAdd";
import { linkedEnvironmentPrefillAtom } from "./linkedEnvironmentPrefill";
import { useEnvironmentServerConfig } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function LinkedEnvironmentsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(props.environmentId);
  const canRead = useEnvironmentScope(props.environmentId, AuthAccessReadScope);
  const supported = canRead && offersLinkedEnvironments(config);
  const listAtom = supported
    ? peerLinkEnvironment.list({ environmentId: props.environmentId, input: {} })
    : null;
  const links = useEnvironmentQuery(listAtom);
  const registry = useContext(RegistryContext);
  // Links change outside this client, and the shared list only revalidates when built, so
  // showing the screen and bringing the app back ask again.
  useFocusEffect(
    useCallback(() => {
      if (listAtom === null) return;
      const askAgain = () => {
        if (!registry.get(listAtom).waiting) registry.refresh(listAtom);
      };
      askAgain();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") askAgain();
      });
      return () => subscription.remove();
    }, [listAtom, registry]),
  );
  const [nowMs, setNowMs] = useState(Date.now);
  const hasLinks = supported && (links.data?.links.length ?? 0) > 0;
  useFocusEffect(
    useCallback(() => {
      if (!hasLinks) return;
      const updateNow = () => setNowMs(Date.now());
      updateNow();
      const timer = setInterval(updateNow, 60_000);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") updateNow();
      });
      return () => {
        clearInterval(timer);
        subscription.remove();
      };
    }, [hasLinks]),
  );
  if (!supported || links.error || !links.data || links.data.links.length === 0) return null;
  const now = DateTime.makeUnsafe(nowMs);
  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`Linked from ${{ environment: props.environmentLabel }}`}>
        {links.data.links.map((link) => {
          const health = peerLinkHealth(link, now);
          const status =
            health.kind === "expired"
              ? gt`Expired. Link it again with a new pairing code.`
              : health.kind === "unreachable"
                ? (health.detail ?? gt`Not answering right now.`)
                : health.kind === "failing"
                  ? health.detail
                  : health.expiresInDays !== null
                    ? gt`${plural(
                        { count: health.expiresInDays },
                        {
                          one: part`Expires in ${{ count: health.expiresInDays }} day`,
                          other: part`Expires in ${{ count: health.expiresInDays }} days`,
                        },
                      )}`
                    : isNeverExpiring(link.expiresAt)
                      ? gt`Never expires`
                      : gt`Reachable`;
          return (
            <View key={link.environmentId} className="gap-0.5 p-4">
              <View className="flex-row items-center justify-between gap-3">
                <Text className="shrink text-base font-t3-bold text-foreground">{link.label}</Text>
                <ConnectLinkedMachineButton environmentId={props.environmentId} link={link} />
              </View>
              <Text
                className={
                  health.kind === "reachable" && health.expiresInDays === null
                    ? "text-xs text-foreground-muted"
                    : "text-xs text-danger-foreground"
                }
                numberOfLines={2}
              >
                {status}
              </Text>
            </View>
          );
        })}
      </SettingsSection>
    </View>
  );
}

/** Whether this device adds the machines its environments link to with full access. */
export function AutoAddLinkedEnvironmentsSetting() {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const enabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.autoAddLinkedEnvironments !== false
    : true;
  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`This device`}>
        <SettingsSwitchRow
          icon="link"
          label={gt`Add linked machines to this device`}
          subtitle={gt`Machines linked with Full access join this device on their own and are removed when their link loses Full access. One you remove stays removed until you press Connect on it.`}
          disabled={!ready}
          value={enabled}
          onValueChange={(value) => void savePreferences({ autoAddLinkedEnvironments: value })}
        />
      </SettingsSection>
    </View>
  );
}

/** Pairs this device with a full-access link's machine it has not saved. */
function ConnectLinkedMachineButton(props: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const setPrefill = useAtomSet(linkedEnvironmentPrefillAtom);
  const saved = useAtomValue(environmentPresentations.presentationsAtom).has(
    props.link.environmentId,
  );
  const mayPair = useAtomValue(peerLinkEnvironment.pairClient.permissionAtom(props.environmentId));
  const [busy, setBusy] = useState(false);
  if (saved || !mayPair || props.link.access !== "full-access") return null;
  const connect = async () => {
    setBusy(true);
    await forgetRemovedEnvironment(props.link.environmentId);
    const outcome = await connectLinkedMachine(props.environmentId, props.link).finally(() =>
      setBusy(false),
    );
    if (outcome.type === "unreachable") {
      Dialog.alert(
        gt`${{ label: outcome.label }} is not reachable from this device`,
        gt`Join a network it is on, such as its Tailscale network, and try again.`,
      );
    } else if (outcome.type === "manual") {
      setPrefill({
        environmentId: props.link.environmentId,
        label: outcome.label,
        host: outcome.host,
      });
      navigation.navigate("ConnectionsNew", { linked: props.link.environmentId });
    }
  };
  return (
    <Button
      size="compact"
      label={busy ? gt`Connecting…` : gt`Connect`}
      loading={busy}
      onPress={() => void connect()}
    />
  );
}
