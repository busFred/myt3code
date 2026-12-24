import { DEFAULT_SPEECH_POST_PROCESSING_PROMPT } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { MicrophoneOrderList } from "~/components/settings/MicrophoneOrderList";
import { MicrophoneTest } from "~/components/settings/MicrophoneTest";
import {
  CleanupModelRow,
  DictionaryEditor,
  ProjectDictionaryRow,
  VoiceSettingsPanel,
} from "~/components/settings/VoiceSettingsPanel";
import { useClientSettings } from "~/hooks/useSettings";
import { microphoneOrder, preferredMicrophoneId } from "~/speech/microphoneOrder";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import { chooseTranscriptCleanup, useCleanupGrant, useRawAudioChoice } from "~/speech/voiceConsent";

import { useSettingsWindowLocation } from "../location";
import { PanelContent, PanelRows } from "../PanelRows";
import { SelectRow, SwitchRow, useSettingValue } from "../rows";
import { ButtonControl, SwitchControl, TextAreaControl, TextControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { useMicrophones } from "../useMicrophones";

const MODEL_ROWS = [
  "speech-cloud-model",
  "speech-model",
  "speech-models",
  "speech-unload",
  "speech-model-memory",
];

export default function VoiceDictation() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  switch (screen?.name) {
    case "mics":
      return <MicrophonesScreen />;
    case "models":
      return <ModelsScreen />;
    case "words":
      return <WordsScreen />;
    case "project-words":
      return (
        <SubScreen title={gt`Project dictionary`}>
          <PanelContent id="speech-project-dictionary">
            <ProjectDictionaryRow />
          </PanelContent>
        </SubScreen>
      );
    case "cleanup":
      return <CleanupInstructionsScreen />;
  }
  return (
    <Page id="voice-dictation">
      <ListeningSection />
      <Section id="dictation-writing">
        <PanelRows
          ids={[
            "voice-transcription-destination",
            "speech-language",
            "speech-translate",
            "speech-streaming",
            "speech-hardware",
          ]}
          keepHelp={["voice-transcription-destination"]}
        >
          <VoiceSettingsPanel />
        </PanelRows>
        <Row
          id="speech-models"
          control={
            <ButtonControl onClick={() => openScreen("models")}>
              <T>Choose</T>
            </ButtonControl>
          }
        />
        <Row
          id="transcription-test"
          control={
            <ButtonControl onClick={() => openScreen("models")}>
              <T>Test</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="dictation-words">
        <Row
          id="speech-dictionary"
          control={
            <ButtonControl onClick={() => openScreen("words")}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
        <Row
          id="speech-project-dictionary"
          control={
            <ButtonControl onClick={() => openScreen("project-words")}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
        <CorrectionRow />
      </Section>
      <TidyingSection />
    </Page>
  );
}

function ListeningSection() {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const { microphones, refresh } = useMicrophones();
  const microphoneId = useClientSettings((settings) =>
    preferredMicrophoneId(microphoneOrder(settings), microphones),
  );
  const [rawAudio, setRawAudio] = useRawAudioChoice();
  return (
    <Section id="dictation-listening">
      <Row
        id="voice-microphone"
        control={
          <ButtonControl onClick={() => openScreen("mics")}>
            <T context="verb, opens a list to sort">Order</T>
          </ButtonControl>
        }
      />
      <PanelRows ids={["microphone-test"]}>
        <MicrophoneTest
          key={microphoneId}
          microphoneId={microphoneId}
          onMicrophoneAccess={() => void refresh()}
        />
      </PanelRows>
      <SelectRow
        id="dictation-shortcut-mode"
        setting="voiceShortcutMode"
        options={[
          { value: "auto", label: gt`Automatic` },
          { value: "hold", label: gt`Hold` },
          { value: "toggle", label: gt`Press to start and stop` },
        ]}
      />
      <Row
        id="voice-raw-audio"
        control={<SwitchControl checked={rawAudio === true} onChange={setRawAudio} />}
      />
    </Section>
  );
}

function CorrectionRow() {
  const { value, set } = useSettingValue("speechCorrectionWord");
  return (
    <Row
      id="speech-correction-word"
      control={
        <TextControl
          value={value}
          maxLength={50}
          placeholder="sorry"
          dir="auto"
          onCommit={(next) => set(next.trim())}
        />
      }
    />
  );
}

function TidyingSection() {
  const { openScreen } = useSettingsWindowLocation();
  const destination = useVoiceTranscriptionDestination();
  const cleanup = useCleanupGrant() !== null;
  return (
    <Section id="dictation-tidying">
      <SwitchRow
        id="speech-silence-filtering"
        setting="speechSilenceFiltering"
        // Apple Speech and OpenAI skip silence themselves.
        disabled={destination.device || destination.cloudProvider === "openai"}
      />
      <SwitchRow
        id="remove-filler-words"
        setting="speechRemoveFillerWords"
        disabled={destination.device}
      />
      <Row
        id="speech-post-processing"
        control={<SwitchControl checked={cleanup} onChange={chooseTranscriptCleanup} />}
      />
      {cleanup ? (
        <>
          <Row
            id="speech-cleanup-instructions"
            control={
              <ButtonControl onClick={() => openScreen("cleanup")}>
                <T context="verb, opens an editor">Edit</T>
              </ButtonControl>
            }
          />
          <PanelRows ids={["speech-post-processing-model"]}>
            <CleanupModelRow />
          </PanelRows>
        </>
      ) : null}
    </Section>
  );
}

function ModelsScreen() {
  const gt = useGT();
  const { environmentId, localDefaultEnvironmentId, device } = useVoiceTranscriptionDestination();
  return (
    <SubScreen
      title={gt`Dictation models`}
      help={gt`Stored on the machine that writes the text down.`}
    >
      {device || (!environmentId && !localDefaultEnvironmentId) ? (
        <p className="mt-4 text-sm text-muted-foreground">
          {device
            ? gt`This computer uses its own model.`
            : gt`Choose first where your speech is written down.`}
        </p>
      ) : (
        <Section>
          <PanelRows ids={MODEL_ROWS}>
            <VoiceSettingsPanel />
          </PanelRows>
        </Section>
      )}
    </SubScreen>
  );
}

function MicrophonesScreen() {
  const gt = useGT();
  const { microphones } = useMicrophones();
  const settings = useClientSettings();
  return (
    <SubScreen
      title={gt`Microphone order`}
      help={gt`T3 Code uses the first one that is connected.`}
    >
      <div className="mt-3">
        <MicrophoneOrderList order={microphoneOrder(settings)} devices={microphones} />
      </div>
    </SubScreen>
  );
}

function WordsScreen() {
  const gt = useGT();
  const { value, set } = useSettingValue("speechCustomWords");
  return (
    <SubScreen title={gt`Your dictionary`} help={gt`Words dictation should spell your way.`}>
      <div className="mt-3">
        <DictionaryEditor label={gt`dictionary`} words={value} onChange={set} />
      </div>
    </SubScreen>
  );
}

function CleanupInstructionsScreen() {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const { value: prompt, set } = useSettingValue("speechPostProcessingPrompt");
  const saved =
    prompt.mode === "custom" ? prompt.customInstructions : DEFAULT_SPEECH_POST_PROCESSING_PROMPT;
  const [draft, setDraft] = useState(saved);
  return (
    <SubScreen
      title={gt`Cleanup instructions`}
      help={gt`What to fix, and what to leave as you said it.`}
      footer={
        <>
          <Button
            size="sm"
            disabled={draft.trim() === "" || draft === saved}
            onClick={() => {
              set({ mode: "custom", customInstructions: draft });
              back();
            }}
          >
            <T>Save</T>
          </Button>
          <Button size="sm" variant="outline" onClick={back}>
            <T>Cancel</T>
          </Button>
          {prompt.mode === "custom" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                set({ ...prompt, mode: "default" });
                back();
              }}
            >
              <T>Back to the standard ones</T>
            </Button>
          ) : null}
        </>
      }
    >
      <Section>
        <Row
          name={gt`Instructions`}
          wide
          control={<TextAreaControl value={draft} onDraft={setDraft} />}
        />
      </Section>
    </SubScreen>
  );
}
