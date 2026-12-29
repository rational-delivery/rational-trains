// Loaded before a command whose person answers it: what a test writes on its input is what they type.
Object.defineProperty(process.stdin, 'isTTY', { value: true });
