import { marked } from 'marked';
import { DeliveryError } from '../../errors';
import { field } from '../../input';
import { escapeHtml, providerRequest } from '../http';
import type { ChannelPlugin } from '../plugin';

export function mailAddresses(raw: string): string[] {
  const list = raw.split(/[|;,]/).map((v) => v.trim());
  if (
    !list.length ||
    list.length > 10 ||
    list.some(
      (v) =>
        v.length > 254 ||
        !/^[-a-zA-Z0-9.!#$%&'*+/=?^_`{}~]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}$/.test(
          v,
        ),
    )
  )
    throw new DeliveryError('邮箱地址无效，最多 10 位收件人，用 | 分隔');
  return list;
}

const allowedTags = new Set(
  'p br strong em del h1 h2 h3 h4 blockquote ul ol li pre code a table thead tbody tr th td hr'.split(
    ' ',
  ),
);
const droppedTags = new Set(
  'script style iframe object embed template svg math textarea noscript'.split(' '),
);

/** Keeps only basic formatting tags and safe links in Markdown-rendered HTML. */
export async function sanitizeEmailHtml(html: string): Promise<string> {
  const response = new HTMLRewriter()
    .on('*', {
      element(element) {
        const tag = element.tagName;
        if (!allowedTags.has(tag)) {
          if (droppedTags.has(tag)) element.remove();
          else element.removeAndKeepContent();
          return;
        }
        for (const [name, value] of Array.from(element.attributes)) {
          if (!name) continue;
          if (tag === 'a' && name === 'href') {
            try {
              if (['https:', 'http:', 'mailto:'].includes(new URL(value || '').protocol)) continue;
            } catch {
              /* Invalid and relative URLs are removed. */
            }
          }
          if (tag === 'a' && name === 'title') continue;
          element.removeAttribute(name);
        }
      },
    })
    .onDocument({
      comments(comment) {
        comment.remove();
      },
    })
    .transform(new Response(html));
  // Input is bounded by the 16 KiB message limit; HTML is generated locally by marked.
  return response.text();
}

/** Email through the Resend API. */
export const email: ChannelPlugin = {
  validate(input, base) {
    const from = field(input, 'from', 254);
    if (!base.secret || mailAddresses(from).length !== 1)
      throw new Error('邮件需要 Resend API Key 和单个发件邮箱');
    mailAddresses(base.account_id || '');
    return { from, secret: base.secret, account_id: base.account_id };
  },
  async send({ config }, message, { deliveryId }) {
    const text = [message.description, message.content].filter(Boolean).join('\n\n');
    const html =
      message.render_mode === 'markdown'
        ? await sanitizeEmailHtml(await marked.parse(text, { async: false }))
        : `<pre>${escapeHtml(text)}</pre>`;
    const result = await providerRequest(
      'https://api.resend.com/emails',
      {
        from: config.from,
        to: mailAddresses(message.to || config.account_id || ''),
        subject: message.title || message.description.slice(0, 120) || '通知',
        text,
        html,
      },
      {
        Authorization: `Bearer ${config.secret}`,
        ...(deliveryId ? { 'Idempotency-Key': deliveryId } : {}),
      },
    );
    if (typeof result.id !== 'string' || !result.id)
      throw new DeliveryError('邮件服务未返回邮件 ID');
  },
};
