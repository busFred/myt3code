# Answering an agent's questions

An agent asks in a card above the message box. There are two kinds:

- **It waits for you**: The agent stops until you answer, for example before it deletes something.
- **It keeps working**: The card says what the agent assumes until you answer. Your answer can come at any time, also after a restart, and reaches the agent as a message. Dismiss the card to leave the assumption as it is; the agent isn't told.

On web and desktop, close a card of the second kind with its arrow to write an ordinary message, and open it again when you want to answer. With several cards open, each has a row; a question the agent waits for comes first. A thread with an open card can't be settled until you answer or dismiss it.

An agent that ends its reply with a question but shows no card is sent back once, so you hear of it. The thread shows a short note, and counts as finished only after that. Turn it off with **Settings → Sessions → Sending messages → Send agents back when they ask without a card**.

A card can carry what you need to decide: tables, pictures, equations and pages, in a part of its own that scrolls while the question stays in view. The arrows in its header open it large, with your half-typed answer kept; `Esc` goes back. To ask something about the card first, close it with its arrow and write a message: when the agent has answered, your question and its answer are on the card too. On the phone, and in older versions of the app, the card shows without this part and can still be answered.

## Files in answers

When an agent asks a question that accepts a custom answer, you can attach files or paste images alongside (or instead of) a typed response.

- **Web and desktop**: Click **Attach files** or paste an image into the answer field.
- **Mobile**: Tap the attachment button to choose photos or files.

## Behavior and limits

- **Limits**: Up to 100 files across one set of answers, with the same per-file and image size limits as the [composer](./composer.md#attach-files).
- **Per-question drafts**: Each question keeps its own attachments while you move between questions, separate from your main composer draft. Wait for uploads to finish before submitting.
- **How the agent sees them**: Files upload to the thread's environment (including remote environments), and the agent receives their saved file paths with your answer.
- **Availability**: Only shown for questions that accept custom text (not fixed-choice-only questions). Requires an up-to-date server.
- **Cleanup**: Submitted attachments stay in thread history and are cleaned up when you revert past or delete the thread.
