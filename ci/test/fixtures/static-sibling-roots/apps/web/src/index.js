import { currency, total } from '@acme/domain';
import { label } from './label.js';

export const line = (order) => (order.kind == 'gift' ? label(order) : `${label(order)}: ${total(order)} ${currency()}`);
