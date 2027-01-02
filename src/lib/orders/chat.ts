/**
 * Where an order is talked about in the app's chat (pure, no I/O): one channel
 * for each kind of thing Memoura sells, one thread in it for each order.
 */

import { itemsSummary, type OrderItem, type ShopOrder } from './orders'

export const SHOP_CHANNELS = [
  { kind: 'hampers', name: 'Memoura Hampers', topic: 'One thread for each hamper order' },
  { kind: 'polaroids', name: 'Memoura Polaroids', topic: 'One thread for each polaroid order' },
  { kind: 'gifts', name: 'Memoura Gifts', topic: 'One thread for each order of frames, magazines and other gifts' },
  { kind: 'services', name: 'Memoura Services', topic: 'One thread for each design or other service' },
] as const
export type ShopChannelKind = (typeof SHOP_CHANNELS)[number]['kind']

const kindOf = (i: OrderItem): ShopChannelKind =>
  i.kit || i.id === 'hamper' || i.id === 'grand' || i.id === 'abroad' ? 'hampers'
    : i.id === 'service' ? 'services' : i.id === 'polaroid' ? 'polaroids' : 'gifts'

/** An order has one thread. With several kinds in it, the biggest job decides the channel. */
export function orderChannel(items: readonly OrderItem[]): ShopChannelKind {
  const kinds = new Set(items.map(kindOf))
  return (['hampers', 'gifts', 'polaroids', 'services'] as const).find(k => kinds.has(k)) ?? 'gifts'
}

/** The message that starts the thread. No phone, address or money: those stay on the order. */
export function orderChatText(o: Pick<ShopOrder, 'order_no' | 'customer_name' | 'items' | 'needed_by' | 'occasion_note'>): string {
  const day = o.needed_by ? new Date(`${o.needed_by}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null
  return [
    `${o.order_no}: ${o.customer_name}`,
    itemsSummary(o.items),
    ...o.items.filter(i => i.kit && i.meta).map(i => i.meta),
    day && `Needed by ${day}`,
    o.occasion_note && `Customer’s note: ${o.occasion_note}`,
    'Reply in this thread for anything about this order.',
  ].filter(Boolean).join('\n')
}

export const chatThreadHref = (conversationId: string, messageId: string) => `/dashboard/chat?c=${conversationId}&thread=${messageId}`
