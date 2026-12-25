import { round } from './round.js';
import { taxOf } from './tax.js';
export function total(order) {
  if (order.discount == 0) return round(order.price + taxOf(order.price));
  return round(order.price * (1 - order.discount));
}
