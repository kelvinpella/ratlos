import type { DefaultCurrency } from '../config';
import { formatPriceListing } from './prices';
import type { ExchangeRates, PostBatch, StoredMessage } from './types';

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

function indent(value: string): string {
  return value
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
}

export function formatPost(
  batch: Pick<PostBatch, 'groupName' | 'messages'>,
  defaultCurrency: DefaultCurrency = 'TSh',
  rates?: ExchangeRates,
): string {
  const message = joinMessageText(batch.messages);
  const prices = formatPriceListing(message, defaultCurrency, rates);
  const phone = lastSenderPhone(batch.messages);
  const priceListing =
    prices.length > 0
      ? `${prices.join(' ')}\n_(mwk uses black market rate; rates refreshed daily when available)_`
      : '-';

  const fields: [string, string][] = [
    ["🏪 Shop's name:", batch.groupName.trim() || '-'],
    ["📝 Shop's message:", message || '-'],
    ["💰 Shop's Price:", priceListing],
    ["📞 Shop's Phone:", phone ?? '-'],
  ];

  return fields.map(([label, value]) => `*${label}*\n${indent(value)}`).join('\n\n');
}
