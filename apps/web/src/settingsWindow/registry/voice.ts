import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const VOICE_GROUP = {
  id: "voice",
  name: msg("Voice and capture"),
  pages: [
    {
      id: "voice-dictation",
      name: msg("Dictation"),
      sections: [
        {
          id: "dictation-listening",
          name: msg("Listening"),
          settings: [
            {
              id: "voice-microphone",
              name: msg("Microphone"),
              help: msg("Uses the first connected one."),
              differs: "never",
            },
            { id: "microphone-test", name: msg("Test it"), differs: "never" },
            { id: "dictation-shortcut-mode", name: msg("Shortcut"), differs: "computer" },
            {
              id: "voice-raw-audio",
              name: msg("Send audio instead of text"),
              help: msg("For models that can listen."),
              differs: "computer",
            },
          ],
        },
        {
          id: "dictation-writing",
          name: msg("Writing it down"),
          settings: [
            {
              id: "voice-transcription-destination",
              name: msg("Where"),
              help: msg("The machine or service that does it."),
              differs: "never",
            },
            { id: "speech-language", name: msg("Language"), differs: "computer" },
            { id: "speech-models", name: msg("Model"), differs: "never" },
            { id: "transcription-test", name: msg("Try it"), differs: "never" },
            {
              id: "speech-streaming",
              name: msg("Write while you speak"),
              help: msg("Off waits until you stop."),
              differs: "computer",
            },
            {
              id: "speech-translate-to-english",
              name: msg("Translate to English"),
              help: msg("Speak any language and get English text."),
              differs: "computer",
            },
            {
              id: "speech-hardware",
              name: msg("Hardware"),
              help: msg("Also when to free the memory."),
              differs: "never",
            },
          ],
        },
        {
          id: "dictation-words",
          name: msg("Words"),
          settings: [
            {
              id: "speech-dictionary",
              name: msg("Your dictionary"),
              help: msg("Names and terms spelled your way."),
            },
            {
              id: "speech-project-dictionary",
              name: msg("Project dictionary"),
              help: msg("Shared by everyone in the project."),
            },
            {
              id: "speech-correction-word",
              name: msg("Correction phrase"),
              help: msg("Say this to fix a mistake."),
              differs: "computer",
            },
          ],
        },
        {
          id: "dictation-tidying",
          name: msg("Tidying up"),
          settings: [
            { id: "speech-silence-filtering", name: msg("Skip silence"), differs: "computer" },
            {
              id: "remove-filler-words",
              name: msg("Remove filler words"),
              help: msg("Such as um and uh."),
              differs: "computer",
            },
            {
              id: "speech-post-processing",
              name: msg("Clean up the text"),
              help: msg("Sends the text, never the audio."),
              differs: "computer",
            },
            {
              id: "speech-cleanup-instructions",
              name: msg("Instructions"),
              help: msg("What to fix, and what to leave as you said it."),
              differs: "computer",
              indent: true,
            },
            {
              id: "speech-post-processing-model",
              name: msg("Model"),
              differs: "machine",
              indent: true,
            },
          ],
        },
      ],
    },
    {
      id: "voice-read-aloud",
      name: msg("Read aloud"),
      sections: [
        {
          id: "read-aloud-voice",
          name: msg("Voice"),
          settings: [
            {
              id: "read-aloud",
              name: msg("Read answers aloud"),
              help: msg("The voice and service to use."),
            },
          ],
        },
      ],
    },
    {
      id: "voice-capture",
      name: msg("Screen capture"),
      sections: [
        {
          id: "capture-windows",
          name: msg("Capture"),
          settings: [
            {
              id: "snap-shot-enabled",
              name: msg("Capture windows"),
              help: msg("Adds a picture of any window to your message."),
              differs: "never",
              only: "desktop",
            },
            { id: "snap-shot-shortcut", name: msg("Shortcut"), indent: true, only: "desktop" },
            {
              id: "snap-shot-accessibility",
              name: msg("Include the text too"),
              help: msg("When the app makes it available."),
              differs: "computer",
              indent: true,
              only: "desktop",
            },
          ],
        },
        {
          id: "capture-feedback",
          name: msg("Feedback"),
          settings: [
            { id: "snap-shot-sound", name: msg("Sound"), differs: "computer", only: "desktop" },
            { id: "snap-shot-flash", name: msg("Flash"), differs: "computer", only: "desktop" },
            {
              id: "snap-shot-animations",
              name: msg("Animation"),
              differs: "computer",
              only: "desktop",
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
