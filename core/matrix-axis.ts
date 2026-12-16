export const sizeKeyed = (axis: { fromDimensions?: unknown } | null | undefined): boolean => Array.isArray(axis?.fromDimensions) && axis.fromDimensions.length > 0;
