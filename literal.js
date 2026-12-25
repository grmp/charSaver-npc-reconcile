export const encodeLiteral = value => String(value).replace(/\\(?=[{}|])/g, '\\\\');
