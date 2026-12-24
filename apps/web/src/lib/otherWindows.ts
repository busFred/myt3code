type SharedTopic = "client-settings" | "connection-catalog";

const channelName = (topic: SharedTopic) => `t3code:changed:${topic}`;
const channels = new Map<SharedTopic, BroadcastChannel>();

/** One channel per topic and page, since a channel does not hear its own messages. */
function channelOf(topic: SharedTopic): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null;
  let channel = channels.get(topic);
  if (channel === undefined) {
    channel = new BroadcastChannel(channelName(topic));
    channels.set(topic, channel);
  }
  return channel;
}

/** Tells this app's other windows and tabs that something they keep a copy of was saved. */
export function announceSaved(topic: SharedTopic): void {
  channelOf(topic)?.postMessage(null);
}

export function onSavedElsewhere(topic: SharedTopic, listener: () => void): () => void {
  const channel = channelOf(topic);
  channel?.addEventListener("message", listener);
  return () => channel?.removeEventListener("message", listener);
}
