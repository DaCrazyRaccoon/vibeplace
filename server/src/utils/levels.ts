// Test-only (audit L-1, S-8): the game stores calculateLevel of services/pixel.ts,
// which adds 1 and reads LEVEL_BASE_PIXEL and LEVEL_EXPONENT. Both clamp a
// negative count at 0 (audit D-13).
export const calculateLevel = (totalPainted: number): number => {
	const base = Math.pow(30, 0.65);
	return Math.pow(Math.max(0, totalPainted), 0.65) / base;
};

