import type { DefaultCurrency } from '../config';
import { extractPrices } from './prices';
import type { PostBatch, StoredMessage } from './types';

export function joinMessageText(messages: StoredMessage[]): string {
  return messages
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function lastSenderPhone(messages: StoredMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const phone = messages[index]?.senderPhone;
    if (phone) return phone;
  }
  return null;
}

export function formatPost(
  batch: Pick<PostBatch, 'groupName' | 'messages'>,
  defaultCurrency: DefaultCurrency = 'TSh',
): string {
  const message = joinMessageText(batch.messages);
  const prices = extractPrices(message, defaultCurrency);
  const phone = lastSenderPhone(batch.messages);

  const fields: [string, string][] = [
    ["🏪 Shop's name:", batch.groupName.trim() || '-'],
    ["📝 Shop's message:", message || '-'],
    ["💰 Shop's Price:", prices.join(' ') || '-'],
    ["📞 Shop's Phone:", phone ?? '-'],
  ];

  return fields.map(([label, value]) => `*${label}*\n${value}`).join('\n\n');
}
