import type { ChannelPlugin } from '../plugin';

/** Built-in channel that only stores the message. */
export const none: ChannelPlugin = {
  validate: () => ({}),
  async send() {},
};
