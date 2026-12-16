import { ApiError, DeliveryError } from '../../errors';
import { field, record } from '../../input';
import { channelName } from '../config';
import type { ChannelPlugin } from '../plugin';

/** Fans a message out to up to 10 other channels; see resolveTargets in ../config.ts. */
export const group: ChannelPlugin = {
  validate(input) {
    if (!Array.isArray(input.members) || !input.members.length || input.members.length > 10)
      throw new ApiError('群组需要 1–10 个子渠道');
    const members = input.members.map((item) => {
      const member = record(item);
      return { channel: channelName(field(member, 'channel', 256)), to: field(member, 'to', 1024) };
    });
    if (new Set(members.map((m) => JSON.stringify([m.channel, m.to]))).size !== members.length)
      throw new ApiError('群组不能重复包含相同渠道和目标');
    return { members };
  },
  async send() {
    // Messages to a group are stored as one delivery per member channel.
    throw new DeliveryError('群组本身不投递消息');
  },
};
