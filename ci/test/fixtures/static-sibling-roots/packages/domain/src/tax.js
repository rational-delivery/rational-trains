export const taxOf = (price) => price * 0.2;

export const untaxed = (price) => price - taxOf(price);
